//! 同一个项目先取得文件锁再创建 WebView，启动期间的请求由 Unix 数据报套接字排队。
use super::{app_config, system, utils};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, TryLockError},
    io,
    os::unix::{ffi::OsStrExt, net::UnixDatagram},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::Manager;
use tokio::sync::oneshot;

const LOG: &str = "mxu_lib::macos_instance";
static OWNER: Mutex<Option<Owner>> = Mutex::new(None);

struct Owner {
    _lock: File,
    path: PathBuf,
    socket: Option<UnixDatagram>,
}

impl Drop for Owner {
    fn drop(&mut self) {
        // 先清理套接字再释放锁，避免误删重启进程刚绑定的路径。
        let _ = fs::remove_file(&self.path);
    }
}

#[derive(Serialize, Deserialize)]
pub struct AutoStart {
    instance: Option<String>,
    quit_after_run: bool,
}

fn enabled(project: &Path) -> Option<bool> {
    let interface = fs::read_to_string(project.join("interface.json")).ok()?;
    let pi = app_config::parse_jsonc(&interface).ok()?;
    let dir = utils::get_app_data_dir().ok()?.join("config");
    let name = app_config::config_filename(&dir, pi.get("name").and_then(|v| v.as_str()));
    let config = app_config::parse_jsonc(&fs::read_to_string(dir.join(name)).ok()?).ok()?;
    config.get("settings")?.get("singleInstance")?.as_bool()
}

// Finder 和登录项的 TMPDIR 可能不同，应用数据目录也可能超出套接字的路径长度限制。
// 使用 macOS 分配的用户专属目录，只把项目目录的摘要放入文件名。
fn socket_path(project: &Path) -> io::Result<PathBuf> {
    let mut dir = [0u8; libc::PATH_MAX as usize];
    // SAFETY: confstr writes at most dir.len() bytes, including the trailing NUL.
    let len = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            dir.as_mut_ptr().cast(),
            dir.len(),
        )
    };
    if len <= 1 || len > dir.len() {
        return Err(io::Error::other(
            "cannot locate Darwin user temporary directory",
        ));
    }
    let key = format!("{:x}", Sha256::digest(project.as_os_str().as_bytes()));
    let dir = std::ffi::OsStr::from_bytes(&dir[..len - 1]);
    Ok(Path::new(dir).join(format!("mxu-{}.sock", &key[..24])))
}

fn acquire(path: &Path, request: Option<&[u8]>) -> io::Result<Option<Owner>> {
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))?;
    let sender = UnixDatagram::unbound()?;
    sender.set_nonblocking(true)?;
    for _ in 0..40 {
        match file.try_lock() {
            Ok(()) => {
                // 崩溃时系统会释放文件锁，但套接字文件可能还在。
                if let Err(e) = fs::remove_file(path) {
                    if e.kind() != io::ErrorKind::NotFound {
                        return Err(e);
                    }
                }
                return Ok(Some(Owner {
                    _lock: file,
                    path: path.to_owned(),
                    socket: Some(UnixDatagram::bind(path)?),
                }));
            }
            Err(TryLockError::WouldBlock) => {}
            Err(TryLockError::Error(e)) => return Err(e),
        }
        let Some(bytes) = request else {
            return Ok(None);
        };
        match sender.send_to(bytes, path) {
            Ok(_) => return Ok(None),
            // 首个进程可能还没绑定，或正准备更新重启。
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound
                        | io::ErrorKind::ConnectionRefused
                        | io::ErrorKind::WouldBlock
                ) =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                crate::early_log::warn(LOG, &format!("Cannot notify running instance: {e}"));
                return Ok(None);
            }
        }
    }
    crate::early_log::warn(LOG, "Timed out notifying running instance");
    Ok(None)
}

pub fn acquire_or_notify() -> io::Result<bool> {
    let project = utils::get_exe_directory().map_err(io::Error::other)?;
    if enabled(&project) == Some(false) {
        return Ok(true);
    }
    let cli = system::init_cli();
    // 更新重启不分发任务；普通启动只唤起窗口，登录启动携带自动执行参数。
    let request = if system::should_skip_startup_tasks() {
        None
    } else {
        Some(serde_json::to_vec(&cli.autostart.then(|| AutoStart {
            instance: cli.instance.clone(),
            quit_after_run: cli.quit_after_run,
        }))?)
    };
    let Some(owner) = acquire(&socket_path(&project)?, request.as_deref())? else {
        crate::early_log::info(LOG, "Another instance is already running");
        return Ok(false);
    };
    *OWNER.lock().unwrap() = Some(owner);
    Ok(true)
}

pub fn release() {
    OWNER.lock().unwrap().take();
}

// 窗口唤起不依赖 WebView 的初始化或联网检查。登录请求单独保留一次，等前端配置加载完成。
struct Login(Mutex<Option<oneshot::Receiver<AutoStart>>>);

pub fn listen(app: tauri::AppHandle) {
    let Some(socket) = OWNER.lock().unwrap().as_mut().and_then(|o| o.socket.take()) else {
        return;
    };
    let (send, receive) = oneshot::channel();
    app.manage(Login(Mutex::new(Some(receive))));
    std::thread::spawn(move || {
        let mut buffer = [0; 8192];
        let mut login = Some(send);
        while let Ok(n) = socket.recv(&mut buffer) {
            match serde_json::from_slice::<Option<AutoStart>>(&buffer[..n]) {
                Ok(None) => {
                    log::info!("收到重复启动请求，恢复主窗口 (pid={})", std::process::id());
                    crate::tray::show_main_window(&app);
                }
                Ok(Some(args)) => {
                    if let Some(send) = login.take() {
                        let _ = send.send(args);
                    }
                }
                Err(e) => log::warn!("Invalid launch request: {e}"),
            }
        }
    });
}

#[tauri::command]
pub async fn wait_for_macos_autostart(app: tauri::AppHandle) -> Option<AutoStart> {
    let receive = app.try_state::<Login>()?.0.lock().ok()?.take()?;
    receive.await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queues_requests_before_the_owner_is_ready() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sock");
        let owner = acquire(&path, None)?.unwrap();
        let receiver = owner.socket.as_ref().unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(1)))?;
        // 静默重启不占用登录请求，普通启动与自动启动按原顺序到达。
        assert!(acquire(&path, None)?.is_none());
        assert!(acquire(&path, Some(b"null"))?.is_none());
        let login = br#"{"instance":"Day shift","quit_after_run":true}"#;
        assert!(acquire(&path, Some(login))?.is_none());
        let mut buf = [0; 128];
        let n = receiver.recv(&mut buf)?;
        assert_eq!(&buf[..n], b"null");
        let n = receiver.recv(&mut buf)?;
        let args: AutoStart = serde_json::from_slice(&buf[..n])?;
        assert_eq!(args.instance.as_deref(), Some("Day shift"));
        assert!(args.quit_after_run);
        Ok(())
    }

    #[test]
    fn stale_socket_does_not_block_restart_or_another_project() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("first.sock");
        drop(UnixDatagram::bind(&path)?);
        let first = acquire(&path, None)?.unwrap();
        let _other = acquire(&dir.path().join("other.sock"), None)?.unwrap();
        drop(first);
        assert!(!path.exists());
        assert!(acquire(&path, None)?.is_some());
        Ok(())
    }
}
