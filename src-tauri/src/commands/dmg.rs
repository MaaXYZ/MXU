//! macOS full-bundle updates. The installed executable doubles as a short-lived
//! helper, so projects do not have to ship a second binary in their DMGs.
use super::{app_config::parse_jsonc, utils, MaaState};
use anyhow::{bail, ensure, Context, Result};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{
    NSBundle, NSBundleExecutableArchitectureARM64, NSBundleExecutableArchitectureX86_64, NSDate,
    NSNumber, NSRunLoop, NSString,
};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    env,
    ffi::CString,
    fs,
    io::{self, BufRead, BufReader, Write},
    os::unix::{ffi::OsStrExt, fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::Manager;
use tempfile::TempDir;

static COMMITTING: AtomicBool = AtomicBool::new(false);

pub(super) fn committing() -> bool {
    COMMITTING.load(Ordering::SeqCst)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    image: PathBuf,
    version: String,
    #[serde(flatten)]
    source: Source,
    skip_startup_tasks: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "downloadSource", rename_all = "lowercase")]
enum Source {
    GitHub {
        proxy: Option<String>,
        #[serde(rename = "githubPat")]
        github_pat: Option<String>,
    },
    MirrorChyan {
        sha256: String,
    },
}

#[derive(Deserialize)]
struct Bundle {
    #[serde(rename = "CFBundleIdentifier")]
    id: String,
    #[serde(rename = "CFBundleExecutable")]
    executable: String,
    #[serde(rename = "CFBundleVersion")]
    build: String,
}

#[derive(Deserialize)]
struct Project {
    name: String,
    version: String,
    github: Option<String>,
    mirrorchyan_rid: Option<String>,
}

fn version(raw: &str) -> Result<Version> {
    Ok(Version::parse(raw.trim_start_matches(['v', 'V']))?)
}

fn repository(url: &str) -> Option<(&str, &str)> {
    let path = url
        .trim_end_matches('/')
        .strip_prefix("https://github.com/")?;
    let (owner, repo) = path.strip_suffix(".git").unwrap_or(path).split_once('/')?;
    let valid = |s: &str| {
        !matches!(s, "" | "." | "..")
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    (valid(owner) && valid(repo)).then_some((owner, repo))
}

fn read_bundle(app: &Path) -> Result<(Bundle, Project)> {
    ensure!(app.symlink_metadata()?.is_dir(), "invalid bundle");
    let contents = app.join("Contents");
    let info: Bundle = plist::from_file(contents.join("Info.plist"))?;
    ensure!(
        !info.id.is_empty()
            && !info.build.is_empty()
            && Path::new(&info.executable).file_name() == Some(info.executable.as_ref()),
        "invalid Info.plist"
    );
    let macos = contents.join("MacOS");
    let exe = macos.join(&info.executable);
    ensure!(
        exe.canonicalize()? == exe && exe.is_file(),
        "invalid executable"
    );
    let pi = macos.join("interface.json");
    ensure!(
        pi.canonicalize()?.starts_with(app),
        "external interface.json"
    );
    let project = serde_json::from_value(parse_jsonc(&fs::read_to_string(pi)?)?)?;
    Ok((info, project))
}

// Each channel has its own release metadata. Never look up a mirror asset on GitHub.
fn check_digest(release: &serde_json::Value, tag: &str, digest: &str) -> Result<()> {
    ensure!(
        release["tag_name"] == tag && release["draft"] == false,
        "invalid release"
    );
    let assets = release["assets"].as_array().context("missing assets")?;
    let matches = assets.iter().any(|asset| {
        asset["name"]
            .as_str()
            .is_some_and(|name| name.to_ascii_lowercase().ends_with(".dmg"))
            && asset["digest"] == digest
    });
    ensure!(matches, "release digest missing or mismatched");
    Ok(())
}

fn verify_release(project: &Project, req: &Request, digest: &str) -> Result<()> {
    let (proxy, github_pat) = match &req.source {
        Source::MirrorChyan { sha256 } => {
            ensure!(
                project
                    .mirrorchyan_rid
                    .as_deref()
                    .is_some_and(|id| !id.is_empty()),
                "missing MirrorChyan resource"
            );
            let expected = sha256.strip_prefix("sha256:").unwrap_or(sha256);
            ensure!(
                expected.len() == 64
                    && expected.bytes().all(|b| b.is_ascii_hexdigit())
                    && digest.eq_ignore_ascii_case(expected),
                "MirrorChyan digest mismatch"
            );
            return Ok(());
        }
        Source::GitHub { proxy, github_pat } => (proxy, github_pat),
    };
    let repo = project
        .github
        .as_deref()
        .and_then(repository)
        .context("unsupported project repository")?;
    let mut client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("MXU")
        .timeout(Duration::from_secs(25));
    if let Some(proxy) = proxy.as_deref().filter(|s| !s.is_empty()) {
        client =
            client.proxy(reqwest::Proxy::all(proxy).map_err(|_| anyhow::anyhow!("invalid proxy"))?);
    }
    let client = client.build()?;
    let digest = format!("sha256:{digest}");
    let target = version(&req.version)?;
    let url = format!(
        "https://api.github.com/repos/{}/{}/releases/tags",
        repo.0, repo.1
    );
    for tag in [format!("v{target}"), target.to_string()] {
        let mut get = client.get(format!("{url}/{tag}"));
        if let Some(pat) = github_pat.as_deref().filter(|p| !p.trim().is_empty()) {
            get = get.bearer_auth(pat);
        }
        let response = get.send()?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            continue;
        }
        let release: serde_json::Value = response.error_for_status()?.json()?;
        return check_digest(&release, &tag, &digest);
    }
    bail!("release not found")
}

fn run(cmd: &mut Command) -> Result<()> {
    let output = cmd.stdin(Stdio::null()).output()?;
    ensure!(
        output.status.success(),
        "{:?} failed: {}",
        cmd.get_program(),
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

fn verify_signature(current: &Path, next: &Path) -> Result<()> {
    let mut verify = Command::new("/usr/bin/codesign");
    verify.args(["--verify", "--deep", "--strict"]);
    let info = Command::new("/usr/bin/codesign")
        .args(["-d", "-r-"])
        .arg(current)
        .output()?;
    ensure!(info.status.success(), "cannot identify installed signature");
    let signature = format!(
        "{}\n{}",
        String::from_utf8_lossy(&info.stdout),
        String::from_utf8_lossy(&info.stderr)
    );
    // Ad-hoc bundles have a synthetic cdhash requirement that changes each build.
    if !signature
        .lines()
        .any(|line| line.starts_with("# designated => cdhash "))
    {
        let requirement = signature
            .lines()
            .find_map(|line| line.trim_start_matches("# ").strip_prefix("designated => "))
            .context("missing designated requirement")?;
        verify.arg(format!("-R={requirement}"));
    }
    run(verify.arg(next))
}

fn stage(app: &Path, req: &Request, work: &Path) -> Result<PathBuf> {
    let (installed, project) = read_bundle(app)?;
    let target = version(&req.version)?;
    ensure!(
        target.cmp_precedence(&version(&project.version)?).is_gt(),
        "not an upgrade"
    );
    let cache = utils::get_app_data_dir()
        .map_err(anyhow::Error::msg)?
        .join("cache")
        .canonicalize()?;
    let source = req.image.canonicalize()?;
    ensure!(
        source.parent() == Some(&cache)
            && source
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("dmg"))
            && req.image.symlink_metadata()?.is_file(),
        "invalid cache path"
    );
    // Verify and mount the same private snapshot, never a path a later download can overwrite.
    let copy = work.join("update.dmg");
    fs::copy(&source, &copy)?;
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(&copy)?, &mut hash)?;
    verify_release(&project, req, &format!("{:x}", hash.finalize()))?;
    let mount = tempfile::tempdir()?;
    run(Command::new("/usr/bin/hdiutil")
        .args([
            "attach",
            "-readonly",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
        ])
        .arg(mount.path())
        .arg(&copy))?;
    let staged = work.join("next.app");
    let copied = (|| -> Result<()> {
        let mut apps = fs::read_dir(mount.path())?
            .collect::<io::Result<Vec<_>>>()?
            .into_iter()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|s| s == "app"));
        let src = apps.next().context("no application in DMG")?;
        ensure!(
            apps.next().is_none() && src.symlink_metadata()?.is_dir(),
            "ambiguous DMG"
        );
        run(Command::new("/usr/bin/ditto").arg(src).arg(&staged))
    })();
    let detached = run(Command::new("/usr/bin/hdiutil")
        .arg("detach")
        .arg(mount.path()));
    if detached.is_err() {
        let _ = mount.keep();
    }
    detached?;
    copied?;
    fs::remove_file(copy)?;
    let (next, pi) = read_bundle(&staged)?;
    ensure!(
        installed.id == next.id
            && installed.executable == next.executable
            && pi.name == project.name
            && pi.github.as_deref().and_then(repository)
                == project.github.as_deref().and_then(repository)
            && (!matches!(req.source, Source::MirrorChyan { .. })
                || pi.mirrorchyan_rid == project.mirrorchyan_rid)
            && version(&pi.version)? == target,
        "project, bundle or version mismatch"
    );
    verify_signature(app, &staged)?;
    verify_architecture(&staged, &super::system::get_arch())?;
    Ok(staged)
}

// Use the same host architecture as the downloader. Under Rosetta, invoking
// lipo can itself fail when the installed developer tools are arm64-only.
fn verify_architecture(app: &Path, host: &str) -> Result<()> {
    let arch = match host {
        "arm64" | "aarch64" => NSBundleExecutableArchitectureARM64,
        "x86_64" => NSBundleExecutableArchitectureX86_64,
        _ => bail!("unsupported macOS architecture: {host}"),
    };
    let path = NSString::from_str(app.to_str().context("invalid application path")?);
    let slices = NSBundle::bundleWithPath(&path)
        .and_then(|bundle| bundle.executableArchitectures())
        .context("cannot read bundle architectures")?;
    ensure!(
        slices.containsObject(&NSNumber::new_u32(arch)),
        "update does not support {host}"
    );
    Ok(())
}

fn exchange(app: &Path, staged: &Path) -> Result<()> {
    let a = CString::new(app.as_os_str().as_bytes())?;
    let b = CString::new(staged.as_os_str().as_bytes())?;
    // SAFETY: both paths are live, nul-terminated C strings. RENAME_SWAP is
    // atomic, or fails without moving either directory.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

const RECOVERY_ENV: &str = "MXU_DMG_RECOVERY";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    download_source: String,
    sha256: Option<String>,
    version: String,
    image: PathBuf,
    restored: bool,
    manual: bool,
}

// Only a relaunched old binary can receive this result. Never accept an
// installation directory or credentials from the environment.
#[tauri::command]
pub fn dmg_recovery() -> Option<Recovery> {
    let report: Recovery = serde_json::from_str(&env::var(RECOVERY_ENV).ok()?).ok()?;
    let cache = utils::get_app_data_dir().ok()?.join("cache");
    if report.image.parent() != Some(cache.as_path()) || version(&report.version).is_err() {
        return None;
    }
    Some(report)
}

fn needs_manual_install(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem
    )
}

fn read_config(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn restore_config(path: &Path, original: Option<&[u8]>) -> Result<()> {
    if let Some(data) = original {
        let mut temp =
            tempfile::NamedTempFile::new_in(path.parent().context("no config directory")?)?;
        temp.write_all(data)?;
        temp.persist(path)?;
    } else if let Err(e) = fs::remove_file(path) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(e.into());
        }
    }
    Ok(())
}

fn launch_command(exe: &Path, args: &[String]) -> Result<Command> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .env_remove(RECOVERY_ENV)
        .current_dir(exe.parent().context("no parent")?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

fn launch(exe: &Path, args: &[String]) -> Result<Child> {
    Ok(launch_command(exe, args)?.spawn()?)
}

fn restart_args(mut args: Vec<String>, skip: bool) -> Vec<String> {
    if skip && !args.iter().any(|a| a == "--skip-startup-tasks") {
        args.insert(0, "--skip-startup-tasks".into());
    }
    args
}

fn confirm_launch(child: &mut Child, quit_after_run: bool) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            ensure!(
                quit_after_run && status.success(),
                "new application exited: {status}"
            );
            return Ok(());
        }
        if NSRunningApplication::runningApplicationWithProcessIdentifier(child.id() as i32)
            .is_some_and(|app| app.isFinishedLaunching())
        {
            std::thread::sleep(Duration::from_secs(3));
            if let Some(status) = child.try_wait()? {
                ensure!(quit_after_run && status.success(), "early exit: {status}");
            }
            return Ok(());
        }
        NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.25));
    }
    bail!("launch timeout")
}

fn replace(
    app: &Path,
    staged: &Path,
    mut work: TempDir,
    start: impl FnOnce() -> Result<()>,
) -> Result<()> {
    exchange(app, staged)?;
    // The staging directory now holds the only copy of the old application.
    // Preserve it even on unwinding until launch or rollback is confirmed.
    work.disable_cleanup(true);
    if let Err(error) = start() {
        if let Err(rollback) = exchange(app, staged) {
            bail!(
                "rollback failed: {rollback}, original kept at {:?}",
                work.keep()
            );
        }
        work.disable_cleanup(false);
        return Err(error);
    }
    work.disable_cleanup(false);
    Ok(())
}

// Run on the helper's main thread before Tauri creates windows or starts any
// services. Neither the installation path nor the release repository comes from IPC.
pub fn run_helper() -> Result<()> {
    let parent = std::os::unix::process::parent_id();
    let exe = env::current_exe()?.canonicalize()?;
    let app = utils::macos_app_bundle(&exe).context("not a bundle")?;
    let (info, project) = read_bundle(&app)?;
    ensure!(
        app.join("Contents/MacOS").join(info.executable) == exe,
        "not the main executable"
    );
    let original = app.metadata()?.ino();
    let config_dir = utils::get_app_data_dir()
        .map_err(anyhow::Error::msg)?
        .join("config");
    let config = config_dir.join(super::app_config::config_filename(
        &config_dir,
        Some(&project.name),
    ));
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    let req: Request = serde_json::from_str(&line)?;
    // Two running instances of the same bundle must not stage competing updates.
    let lock = fs::File::open(&exe)?;
    if let Err(error) = lock.try_lock() {
        println!("busy");
        bail!("another update is active: {error}");
    }
    let work = match tempfile::Builder::new()
        .prefix(".mxu-update-")
        .tempdir_in(app.parent().context("no installation directory")?)
    {
        Ok(work) => work,
        Err(e) if needs_manual_install(&e) => {
            println!("manual");
            return Ok(());
        }
        Err(e) => return Err(e.into()),
    };
    let input_id = req.image.symlink_metadata()?.ino();
    let staged = stage(&app, &req, work.path())?;
    // Ensure we can read the user's current configuration before requesting shutdown.
    if config.try_exists()? {
        fs::File::open(&config)?;
    }
    println!("ready");
    io::stdout().flush()?;
    line.clear();
    io::stdin().read_line(&mut line)?;
    if line.trim() != "commit" {
        return Ok(());
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    while std::os::unix::process::parent_id() == parent {
        ensure!(Instant::now() < deadline, "host has not exited");
        std::thread::sleep(Duration::from_millis(100));
    }
    ensure!(
        app.metadata()?.ino() == original,
        "host changed during staging"
    );
    let args = restart_args(env::args().skip(2).collect(), req.skip_startup_tasks);
    let quit_after_run = args
        .iter()
        .any(|s| matches!(s.as_str(), "-q" | "--quit-after-run"))
        && !args.iter().any(|s| s == "--skip-startup-tasks");
    let mut swapped = false;
    let saved = read_config(&config);
    let result = saved
        .as_ref()
        .map_err(|e| anyhow::anyhow!("cannot snapshot config: {e}"))
        .and_then(|_| {
            replace(&app, &staged, work, || {
                swapped = true;
                let mut child = launch(&exe, &args)?;
                if let Err(e) = confirm_launch(&mut child, quit_after_run) {
                    if child.try_wait()?.is_none() {
                        child.kill()?;
                        child.wait()?;
                    }
                    return Err(e);
                }
                Ok(())
            })
        });
    if let Err(error) = result {
        if app.metadata()?.ino() == original {
            if swapped {
                if let Ok(snapshot) = saved {
                    if let Err(e) = restore_config(&config, snapshot.as_deref()) {
                        eprintln!("Could not restore config: {e}");
                    }
                }
            }
            // The failed process may already have consumed both WebView storage keys.
            // The helper is the only process that knows if the swap actually happened.
            // Do not expose the GitHub token or proxy in the recovery environment.
            let (source, sha256) = match req.source {
                Source::GitHub { .. } => ("github", None),
                Source::MirrorChyan { sha256 } => ("mirrorchyan", Some(sha256)),
            };
            let recovery = Recovery {
                download_source: source.into(),
                sha256,
                version: req.version,
                image: req.image,
                restored: swapped,
                manual: !swapped
                    && error
                        .downcast_ref::<io::Error>()
                        .is_some_and(needs_manual_install),
            };
            let report = serde_json::to_string(&recovery)?;
            let args = restart_args(args, true);
            launch_command(&exe, &args)?
                .env(RECOVERY_ENV, report)
                .spawn()?;
        }
        return Err(error);
    }
    if req
        .image
        .symlink_metadata()
        .is_ok_and(|m| m.ino() == input_id)
    {
        let _ = super::update::archive_to_data_old(&req.image);
    }
    Ok(())
}

fn check_idle(app: &tauri::AppHandle, commit: bool) -> Result<()> {
    let state = app.state::<Arc<MaaState>>();
    let instances = state
        .instances
        .lock()
        .map_err(|_| anyhow::anyhow!("instance lock"))?;
    ensure!(
        !instances
            .values()
            .any(|i| i.is_running() || i.stop_in_progress),
        "busy"
    );
    // Same instances lock as acquire_task_start. A start either owns a
    // visible StartPermit already or observes COMMITTING before submission.
    if commit {
        ensure!(!COMMITTING.swap(true, Ordering::SeqCst), "busy");
    }
    Ok(())
}

fn install(app: tauri::AppHandle, request: Request) -> Result<bool> {
    let exe = env::current_exe()?;
    // Preserve the previous installer flow for portable clients with external resources.
    if utils::macos_app_bundle(&exe).is_none()
        || !exe
            .parent()
            .is_some_and(|dir| dir.join("interface.json").is_file())
    {
        return Ok(false);
    }
    check_idle(&app, false)?;
    let log = fs::OpenOptions::new().create(true).append(true).open(
        utils::get_app_data_dir()
            .map_err(anyhow::Error::msg)?
            .join("dmg-update.log"),
    )?;
    let mut child = Command::new(&exe)
        .env_remove(RECOVERY_ENV)
        .arg("--mxu-dmg-helper")
        .args(env::args_os().skip(1))
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    serde_json::to_writer(&mut input, &request)?;
    input.write_all(b"\n")?;
    let mut answer = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut answer)?;
    if answer.trim() != "ready" {
        drop(input);
        let _ = child.wait();
        ensure!(answer.trim() != "busy", "busy");
        ensure!(answer.trim() != "manual", "manual");
        bail!("DMG staging failed")
    }
    let commit = check_idle(&app, true).and_then(|_| {
        input.write_all(b"commit\n").map_err(|error| {
            COMMITTING.store(false, Ordering::SeqCst);
            error.into()
        })
    });
    if let Err(error) = commit {
        drop(input);
        let _ = child.wait();
        return Err(error);
    }
    app.exit(0);
    Ok(true)
}

#[tauri::command]
pub async fn install_dmg(app: tauri::AppHandle, request: Request) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || install(app, request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mirror_verification_needs_only_the_digest_from_its_own_response() {
        let project = Project {
            name: "example".into(),
            version: "1.0.0".into(),
            github: None,
            mirrorchyan_rid: Some("example".into()),
        };
        let digest = "ab".repeat(32);
        let request = |hash: &str| {
            serde_json::from_value::<Request>(json!({
                "image":"/fixture/app.dmg","version":"2.0.0","skipStartupTasks":false,
                "downloadSource":"mirrorchyan","sha256":hash
            }))
            .unwrap()
        };
        assert!(verify_release(&project, &request(&digest.to_uppercase()), &digest).is_ok());
        for bad in ["", "abcd", &"ef".repeat(32)] {
            assert!(verify_release(&project, &request(bad), &digest).is_err());
        }
    }

    #[test]
    fn use_the_host_slice_for_a_translated_client() -> Result<()> {
        // A thin ARM64 image must be accepted for an Apple Silicon host
        // independently of the architecture running the updater.
        let temp = tempfile::tempdir()?;
        let bundle = temp.path().join("Example.app");
        let macos = bundle.join("Contents/MacOS");
        fs::create_dir_all(&macos)?;
        fs::write(
            bundle.join("Contents/Info.plist"),
            r#"<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Example</string><key>CFBundleIdentifier</key><string>org.example.arch-test</string></dict></plist>"#,
        )?;
        let header = [
            0xfeed_facfu32,
            NSBundleExecutableArchitectureARM64,
            0,
            2,
            0,
            0,
            0,
            0,
        ];
        let mut contents: Vec<u8> = header.into_iter().flat_map(u32::to_le_bytes).collect();
        contents.resize(4096, 0);
        fs::write(macos.join("Example"), contents)?;
        verify_architecture(&bundle, "arm64")?;
        verify_architecture(&bundle, "aarch64")?;
        assert!(verify_architecture(&bundle, "x86_64").is_err());
        assert!(verify_architecture(&bundle, "unknown").is_err());
        Ok(())
    }

    #[test]
    fn only_github_project_urls_are_accepted() {
        assert_eq!(
            repository("https://github.com/owner/repo.git/"),
            Some(("owner", "repo"))
        );
        for url in [
            "http://github.com/a/b",
            "https://github.com./a/b",
            "https://github.com/a/b/extra",
            "https://github.com/a/..",
            "https://github.com/a/b?x",
        ] {
            assert_eq!(repository(url), None);
        }
    }

    #[test]
    fn release_digest_is_bound_to_the_tag_and_a_dmg_asset() {
        let mut release = json!({"tag_name":"v1.2.3","draft":false,"assets":[
            {"name":"app.zip","digest":"sha256:other"},
            {"name":"app.dmg","digest":"sha256:good"}]});
        assert!(check_digest(&release, "v1.2.3", "sha256:good").is_ok());
        for bad in ["sha256:other", "sha256:wrong"] {
            assert!(check_digest(&release, "v1.2.3", bad).is_err());
        }
        assert!(check_digest(&release, "v1.2.4", "sha256:good").is_err());
        release["draft"] = true.into();
        assert!(check_digest(&release, "v1.2.3", "sha256:good").is_err());
        release["draft"] = false.into();
        release["assets"][1]["digest"] = serde_json::Value::Null;
        assert!(check_digest(&release, "v1.2.3", "sha256:good").is_err());
    }

    #[test]
    fn rollback_when_replacement_exits_during_startup() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let app = dir.path().join("Test Project.app");
        fs::create_dir(&app)?;
        let original = app.metadata()?.ino();
        let work = tempfile::tempdir_in(dir.path())?;
        let staged = work.path().join("next.app");
        fs::create_dir(&staged)?;
        let new = staged.metadata()?.ino();
        let result = replace(&app, &staged, work, || {
            assert_eq!(app.metadata()?.ino(), new);
            assert_eq!(staged.metadata()?.ino(), original);
            confirm_launch(&mut launch(Path::new("/usr/bin/false"), &[])?, false)
        });
        assert!(result.is_err());
        assert_eq!(app.metadata()?.ino(), original);
        assert!(!staged.exists());
        Ok(())
    }

    #[test]
    fn successful_launch_keeps_new_bundle_and_cleans_staging() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let app = dir.path().join("Host.app");
        fs::create_dir(&app)?;
        let work = tempfile::tempdir_in(dir.path())?;
        let staged = work.path().join("next.app");
        fs::create_dir(&staged)?;
        let new = staged.metadata()?.ino();
        let mut started = false;
        replace(&app, &staged, work, || {
            assert_eq!(app.metadata()?.ino(), new);
            started = true;
            Ok(())
        })?;
        assert!(started);
        assert_eq!(app.metadata()?.ino(), new);
        assert!(!staged.exists());
        Ok(())
    }
    #[test]
    fn skip_preserves_launch_options_and_parses_once() {
        use clap::Parser;
        let args: Vec<String> = ["--autostart", "--instance", "work profile", "-q"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        assert_eq!(restart_args(args.clone(), false), args);
        let once = restart_args(args, true);
        assert_eq!(restart_args(once.clone(), true), once);
        let cli = super::super::system::Cli::try_parse_from(
            std::iter::once("test".to_owned()).chain(once),
        )
        .unwrap();
        assert_eq!(cli.instance.as_deref(), Some("work profile"));
        assert!(cli.autostart && cli.quit_after_run);
    }

    #[test]
    fn successful_one_shot_is_not_a_crash() -> Result<()> {
        let mut done = launch(Path::new("/usr/bin/true"), &[])?;
        done.wait()?;
        confirm_launch(&mut done, true)?;
        assert!(confirm_launch(&mut done, false).is_err());
        let mut failed = launch(Path::new("/usr/bin/false"), &[])?;
        failed.wait()?;
        assert!(confirm_launch(&mut failed, true).is_err());
        Ok(())
    }

    #[test]
    fn rollback_restores_the_original_config_or_its_absence() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let config = dir.path().join("mxu.json");
        let absent = read_config(&config)?;
        fs::write(&config, b"new")?;
        restore_config(&config, absent.as_deref())?;
        assert!(!config.exists());
        fs::write(&config, b"old")?;
        let saved = read_config(&config)?;
        fs::write(&config, b"new")?;
        restore_config(&config, saved.as_deref())?;
        assert_eq!(fs::read(&config)?, b"old");
        assert!(read_config(dir.path()).is_err());
        Ok(())
    }

    #[test]
    fn read_only_locations_offer_manual_installation() {
        assert!(needs_manual_install(&io::Error::from_raw_os_error(
            libc::EACCES
        )));
        assert!(needs_manual_install(&io::Error::from_raw_os_error(
            libc::EROFS
        )));
        assert!(!needs_manual_install(&io::Error::from_raw_os_error(
            libc::ENOSPC
        )));
    }
}
