use crate::early_log;
use std::time::Instant;
use tauri::Manager;
use winsafe::{co, HPROCESS};

const PREVIOUS_BROWSER: &str = "MXU_PREVIOUS_WEBVIEW2_BROWSER";
const WAIT_MS: u32 = 5_000;
const TARGET: &str = "mxu::webview2";

struct Browser {
    pid: u32,
    created: u64,
}

fn browser_identity(
    webview: tauri::webview::PlatformWebview,
) -> Result<Browser, Box<dyn std::error::Error>> {
    let mut pid = 0;
    // SAFETY: with_webview 在 WebView 所属线程执行，pid 在调用期间可写。
    unsafe {
        webview
            .controller()
            .CoreWebView2()?
            .BrowserProcessId(&mut pid)?
    };
    let process = HPROCESS::OpenProcess(co::PROCESS::QUERY_LIMITED_INFORMATION, false, pid)?;
    let created = process.GetProcessTimes()?.0.into();
    Ok(Browser { pid, created })
}

// Exit 时窗口可能已销毁，提前记录浏览器身份。
pub fn remember(window: &tauri::WebviewWindow) {
    let app = window.app_handle().clone();
    if let Err(err) = window.with_webview(move |view| match browser_identity(view) {
        Ok(browser) => {
            app.manage(browser);
        }
        Err(err) => log::warn!("读取 WebView2 浏览器身份失败: {err}"),
    }) {
        log::warn!("获取主 WebView 失败: {err}");
    }
}

// Tauri 在 Exit 回调结束后通过 Command::spawn 拉起新实例。
pub fn prepare(app: &tauri::AppHandle) {
    if let Some(browser) = app.try_state::<Browser>() {
        let Browser { pid, created } = *browser;
        std::env::set_var(PREVIOUS_BROWSER, format!("{pid}:{created}"));
        log::info!("[exit] 重启时等待 WebView2 浏览器 pid={pid}");
    }
}

pub fn wait_for_previous() {
    let Ok(value) = std::env::var(PREVIOUS_BROWSER) else {
        return;
    };
    std::env::remove_var(PREVIOUS_BROWSER);
    let Some((pid, created)) = value.split_once(':') else {
        return;
    };
    if let (Ok(pid), Ok(created)) = (pid.parse(), created.parse()) {
        if let Err(err) = wait_for_browser(pid, created) {
            early_log::warn(TARGET, &format!("等待旧浏览器失败 pid={pid}: {err}"));
        }
    }
}

fn wait_for_browser(pid: u32, created: u64) -> winsafe::SysResult<()> {
    let access = co::PROCESS::QUERY_LIMITED_INFORMATION | co::PROCESS::SYNCHRONIZE;
    let process = match HPROCESS::OpenProcess(access, false, pid) {
        Err(co::ERROR::INVALID_PARAMETER) => return Ok(()), // 进程已经退出
        result => result?,
    };
    // 在同一个句柄上校验和等待，避免 PID 复用。
    if u64::from(process.GetProcessTimes()?.0) != created {
        return Ok(());
    }
    let start = Instant::now();
    if process.WaitForSingleObject(Some(WAIT_MS))? == co::WAIT::TIMEOUT {
        early_log::warn(
            TARGET,
            &format!("等待旧浏览器超时 pid={pid}，{WAIT_MS}ms 后继续启动"),
        );
    } else {
        let ms = start.elapsed().as_millis();
        early_log::info(TARGET, &format!("旧浏览器已退出 pid={pid} 等待 {ms}ms"));
    }
    Ok(())
}
