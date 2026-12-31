// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
mod webview2;

/// 启动早期日志的 target
#[cfg(target_os = "windows")]
const LOG_TARGET: &str = "mxu::startup";

fn main() {
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mxu-dmg-helper")) {
        if let Err(error) = mxu_lib::commands::dmg::run_helper() {
            eprintln!("DMG update: {error:#}");
            std::process::exit(1);
        }
        return;
    }

    let _cli = mxu_lib::commands::system::init_cli();

    #[cfg(target_os = "windows")]
    {
        // 单实例：同一安装目录已有实例时唤起其窗口并退出。
        if !mxu_lib::single_instance::acquire_or_activate() {
            return;
        }

        use mxu_lib::early_log;
        let elevated = mxu_lib::commands::system::is_elevated();
        let executable = std::env::current_exe().ok();
        early_log::info(
            LOG_TARGET,
            &format!("[startup] 进程启动 elevated={elevated} exe={executable:?}"),
        );

        // 设置 WebView2 数据目录为程序所在目录下的 webview_data 文件夹
        // 这样可以避免用户名包含特殊字符（如中文）导致 WebView2 无法创建数据目录的问题
        if let Some(exe_path) = &executable {
            if let Some(exe_dir) = exe_path.parent() {
                let webview_data_dir = exe_dir.join("cache").join("webview_data");
                // 确保目录存在
                let _ = std::fs::create_dir_all(&webview_data_dir);
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_data_dir);

                // 检测已缓存的 WebView2 固定版本运行时
                // 验证目录包含关键文件以确保运行时完整可用
                if let Ok(webview2_runtime_dir) = webview2::get_webview2_runtime_dir() {
                    if webview2_runtime_dir.is_dir()
                        && webview2_runtime_dir.join("msedgewebview2.exe").exists()
                    {
                        std::env::set_var(
                            "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
                            &webview2_runtime_dir,
                        );
                        early_log::info(
                            LOG_TARGET,
                            &format!(
                                "[startup] 使用本地 WebView2 运行时: {}",
                                webview2_runtime_dir.display()
                            ),
                        );
                    } else if webview2_runtime_dir.is_dir() {
                        early_log::warn(
                            LOG_TARGET,
                            &format!(
                                "[startup] 本地 WebView2 运行时目录缺少 msedgewebview2.exe，忽略: {}",
                                webview2_runtime_dir.display()
                            ),
                        );
                    }
                }
            }
        }

        // 已有本地运行时时跳过检测，否则检测系统安装或自动下载
        if std::env::var_os("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER").is_none()
            && !webview2::ensure_webview2()
        {
            early_log::warn(LOG_TARGET, "[startup] WebView2 不可用，退出");
            std::process::exit(1);
        }

        if mxu_lib::elevation::should_elevate_on_startup(elevated) {
            if let Some(exe_path) = executable {
                early_log::info(LOG_TARGET, "[startup] 已保存的实例需要管理员权限，请求提权");
                match mxu_lib::elevation::relaunch_as_admin(&exe_path, false) {
                    Ok(()) => return,
                    Err(e) => early_log::warn(
                        LOG_TARGET,
                        &format!("[startup] 提权失败，以普通权限继续: {e}"),
                    ),
                }
                // 用户取消时可能已有另一实例启动，重新获取锁或唤起该实例。
                if !mxu_lib::single_instance::acquire_or_activate() {
                    return;
                }
            }
        }
    }

    mxu_lib::run()
}
