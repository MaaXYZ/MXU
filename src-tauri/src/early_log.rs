//! 日志插件初始化前的启动诊断日志
//!
//! tauri-plugin-log 在 `tauri::Builder::build` 中才初始化，此前的 `log::*` 调用都会被丢弃。
//! 单实例检测、WebView2 检测、自提权等启动早期阶段，直接按 mxu-tauri.log 的格式追加一行。

use std::io::Write;

pub fn info(target: &str, msg: &str) {
    write("INFO", target, msg);
}

pub fn warn(target: &str, msg: &str) {
    write("WARN", target, msg);
}

pub fn write(level: &str, target: &str, msg: &str) {
    let logs_dir = crate::commands::utils::get_logs_dir();
    let _ = std::fs::create_dir_all(&logs_dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs_dir.join("mxu-tauri.log"))
    {
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let _ = writeln!(
            file,
            "[{}][{}][{}] {} (pid={})",
            now,
            level,
            target,
            msg,
            std::process::id()
        );
    }
}
