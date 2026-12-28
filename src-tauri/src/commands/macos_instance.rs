//! 同一个项目先取得文件锁再创建 WebView，后续启动收到确认后才退出。
use super::{app_config, system, utils};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, TryLockError},
    io::{self, BufReader, Read, Write},
    net::Shutdown,
    os::unix::{
        ffi::OsStrExt,
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;
use tempfile::TempPath;
use tokio::sync::oneshot;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST: u64 = 1024 * 1024;

// 字段按声明顺序释放，先清理套接字路径再解锁，避免误删更新重启后的新套接字。
pub struct Owner {
    _socket_path: TempPath,
    _lock: File,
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
    let text = fs::read_to_string(dir.join(name)).ok()?;
    let config = app_config::parse_jsonc(&text)
        .ok()
        .filter(app_config::is_valid_mxu_config)?;
    config["settings"]["singleInstance"].as_bool()
}

// Finder 和登录项的 TMPDIR 可能不同，应用数据目录也可能超出套接字的路径长度限制。
// 使用 macOS 分配的用户专属目录，只把项目目录的摘要放入文件名。
fn socket_path(project: &Path) -> io::Result<PathBuf> {
    let mut dir = [0u8; libc::PATH_MAX as usize];
    let key = libc::_CS_DARWIN_USER_TEMP_DIR;
    // SAFETY: confstr writes at most dir.len() bytes including the trailing NUL.
    let len = unsafe { libc::confstr(key, dir.as_mut_ptr().cast(), dir.len()) };
    if len <= 1 || len > dir.len() {
        return Err(io::Error::other("invalid Darwin user temporary directory"));
    }
    let key = format!("{:x}", Sha256::digest(project.as_os_str().as_bytes()));
    let dir = std::ffi::OsStr::from_bytes(&dir[..len - 1]);
    Ok(Path::new(dir).join(format!("mxu-{}.sock", &key[..24])))
}

fn acquire(path: PathBuf, request: Option<&[u8]>) -> io::Result<Option<(Owner, UnixListener)>> {
    let file = File::options()
        .append(true)
        .create(true)
        .open(path.with_extension("lock"))?;
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(TryLockError::Error(e)) => return Err(e),
            Err(TryLockError::WouldBlock) => {}
        }
        let Some(bytes) = request else {
            return Ok(None);
        };
        // 已有实例可能尚未绑定或在确认前退出。每次重试先尝试接管锁。
        match notify(&path, bytes) {
            Ok(()) => return Ok(None),
            Err(e) if Instant::now() >= deadline => return Err(e),
            Err(_) => std::thread::sleep(Duration::from_millis(25)),
        }
    }
    // 异常退出可能留下旧套接字，只有持锁者能清理。
    if path.try_exists()? {
        fs::remove_file(&path)?;
    }
    let listener = UnixListener::bind(&path)?;
    let owner = Owner {
        _socket_path: TempPath::from_path(path),
        _lock: file,
    };
    Ok(Some((owner, listener)))
}

fn notify(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut peer = UnixStream::connect(path)?;
    peer.set_write_timeout(Some(TIMEOUT))?;
    peer.set_read_timeout(Some(TIMEOUT))?;
    peer.write_all(bytes)?;
    peer.shutdown(Shutdown::Write)?;
    let mut ack = [0];
    peer.read_exact(&mut ack)?;
    if ack != [1] {
        return Err(io::Error::other("invalid launch acknowledgement"));
    }
    Ok(())
}

pub fn acquire_or_exit() -> io::Result<Option<(Owner, UnixListener)>> {
    let project = utils::get_exe_directory().map_err(io::Error::other)?;
    if enabled(&project) == Some(false) {
        return Ok(None);
    }
    let cli = system::init_cli();
    let login = cli.autostart.then(|| AutoStart {
        instance: cli.instance.clone(),
        quit_after_run: cli.quit_after_run,
    });
    let bytes = serde_json::to_vec(&login)?;
    if bytes.len() as u64 > MAX_REQUEST {
        return Err(io::Error::other("launch request too long"));
    }
    let request = (!system::should_skip_startup_tasks()).then_some(bytes.as_slice());
    match acquire(socket_path(&project)?, request)? {
        Some(primary) => Ok(Some(primary)),
        None => std::process::exit(0),
    }
}

// 窗口唤起不依赖 WebView 的初始化或联网检查。登录请求单独保留一次，等前端配置加载完成。
struct Login(Mutex<Option<oneshot::Receiver<AutoStart>>>);

pub fn listen(app: tauri::AppHandle, socket: UnixListener) {
    let (send, receive) = oneshot::channel();
    app.manage(Login(Mutex::new(Some(receive))));
    std::thread::spawn(move || {
        let mut login = Some(send);
        for connection in socket.incoming() {
            let result = connection.and_then(|mut peer| {
                if let Some(args) = read_request(&mut peer)? {
                    if let Some(send) = login.take() {
                        send.send(args)
                            .map_err(|_| io::Error::other("autostart receiver closed"))?;
                    }
                } else {
                    log::info!("收到重复启动请求，恢复主窗口 (pid={})", std::process::id());
                    crate::tray::show_main_window(&app);
                }
                peer.write_all(&[1])
            });
            if let Err(e) = result {
                log::warn!("Cannot process launch request: {e}");
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    });
}

fn read_request(peer: &mut UnixStream) -> io::Result<Option<AutoStart>> {
    peer.set_read_timeout(Some(TIMEOUT))?;
    Ok(serde_json::from_reader(BufReader::new(
        peer.take(MAX_REQUEST),
    ))?)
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
        let (_owner, listener) = acquire(path.clone(), None)?.unwrap();
        assert!(acquire(path.clone(), None)?.is_none());
        let name = "日常任务".repeat(1000);
        let login =
            serde_json::to_vec(&serde_json::json!({"instance":name,"quit_after_run":true}))?;
        let child = std::thread::spawn(move || {
            for bytes in [b"null".as_slice(), &login] {
                assert!(acquire(path.clone(), Some(bytes)).unwrap().is_none());
            }
        });
        for expected in [None, Some(name)] {
            let (mut peer, _) = listener.accept()?;
            let args = read_request(&mut peer)?;
            assert!(args.as_ref().is_none_or(|a| a.quit_after_run));
            assert_eq!(args.and_then(|a| a.instance), expected);
            assert!(!child.is_finished());
            peer.write_all(&[1])?;
        }
        child.join().unwrap();
        Ok(())
    }

    #[test]
    fn takes_over_when_the_owner_exits_before_ack() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sock");
        let (owner, listener) = acquire(path.clone(), None)?.unwrap();
        let child = std::thread::spawn(move || acquire(path, Some(b"null")));
        let (mut peer, _) = listener.accept()?;
        assert!(read_request(&mut peer)?.is_none());
        drop((owner, listener, peer));
        assert!(child.join().unwrap()?.is_some());
        Ok(())
    }

    #[test]
    fn stale_socket_does_not_block_restart_or_another_project() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("first.sock");
        drop(UnixListener::bind(&path)?);
        let first = acquire(path.clone(), None)?.unwrap();
        let _other = acquire(dir.path().join("other.sock"), None)?.unwrap();
        drop(first);
        assert!(!path.exists());
        assert!(acquire(path, None)?.is_some());
        Ok(())
    }
}
