//! WebView2 检测与安装模块（仅 Windows）

mod detection;
mod dialog;
mod install;

/// 启动早期日志的 target（此阶段日志插件尚未初始化，经 `mxu_lib::early_log` 写入）
const LOG_TARGET: &str = "mxu::webview2";

pub use install::ensure_webview2;
pub use install::get_webview2_runtime_dir;
