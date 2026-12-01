// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
mod webview2;

/// 启动早期日志的 target
#[cfg(target_os = "windows")]
const LOG_TARGET: &str = "mxu::startup";

fn main() {
    let _cli = mxu_lib::commands::system::init_cli();

    #[cfg(target_os = "windows")]
    {
        // 单实例：同一安装目录已有实例时唤起其窗口并退出。
        // 放在自提权之前，避免已有实例时多弹一次 UAC
        if !mxu_lib::single_instance::acquire_or_activate() {
            return;
        }

        use mxu_lib::early_log;
        early_log::info(
            LOG_TARGET,
            &format!(
                "[startup] 进程启动 elevated={} exe={:?}",
                mxu_lib::commands::system::is_elevated(),
                std::env::current_exe().ok()
            ),
        );

        // 设置 WebView2 数据目录为程序所在目录下的 webview_data 文件夹
        // 这样可以避免用户名包含特殊字符（如中文）导致 WebView2 无法创建数据目录的问题
        if let Ok(exe_path) = std::env::current_exe() {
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

        // 启动时自动请求管理员权限：如果当前不是管理员，则自提权重启并退出当前进程
        // 说明：用户在 UAC 对话框中取消时，ShellExecuteEx 会返回 Err，此时继续以普通权限启动。
        // 调试模式下不请求管理员权限，方便开发调试
        if !cfg!(debug_assertions) && !mxu_lib::commands::system::is_elevated() {
            let exe_path = match std::env::current_exe() {
                Ok(p) => p,
                Err(_) => {
                    // 获取路径失败就按普通权限继续
                    mxu_lib::run();
                    return;
                }
            };

            use winsafe::co::{SEE_MASK, SW};
            use winsafe::{ShellExecuteEx, SHELLEXECUTEINFO};

            // 先释放单实例锁，否则提权后的新进程会被当成重复启动
            mxu_lib::single_instance::release();

            early_log::info(LOG_TARGET, "[startup] 非管理员权限，请求提权");
            let command_line = winsafe::GetCommandLine();
            let result = ShellExecuteEx(&SHELLEXECUTEINFO {
                file: &exe_path.to_string_lossy(),
                verb: Option::from("runas"),
                parameters: command_line_parameters(&command_line),
                show: SW::SHOWNORMAL,
                mask: SEE_MASK::NOASYNC | SEE_MASK::FLAG_NO_UI,
                ..Default::default()
            });

            match &result {
                Ok(_) => {
                    early_log::info(LOG_TARGET, "[startup] 提权进程已启动，退出当前进程");
                    // 新的管理员进程已启动，退出当前普通权限进程
                    std::process::exit(0);
                }
                Err(e) => early_log::warn(
                    LOG_TARGET,
                    &format!("[startup] 提权失败，以普通权限继续: {}", e),
                ),
            }

            // 提权失败（如用户取消 UAC），以普通权限继续运行，重新获取单实例锁
            if !mxu_lib::single_instance::acquire_or_activate() {
                return;
            }
        }
    }

    mxu_lib::run()
}

#[cfg(target_os = "windows")]
fn command_line_parameters(command_line: &str) -> Option<&str> {
    // 只跳过 argv[0]，保留其余参数原有的引号和转义。
    let mut in_quotes = false;
    let exe_end = command_line.find(|ch| {
        if ch == '"' {
            in_quotes = !in_quotes;
        }
        !in_quotes && matches!(ch, ' ' | '\t')
    })?;

    let parameters = command_line[exe_end..].trim_start_matches([' ', '\t']);
    (!parameters.is_empty()).then_some(parameters)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::command_line_parameters;

    #[test]
    fn preserves_parameters_after_quoted_executable() {
        let parameters = r#"--autostart --instance "收菜 2" --quit-after-run "" "a\"b""#;
        let command_line = format!("\"C:\\Program Files\\MXU\\mxu.exe\"\t  {parameters}");
        assert_eq!(command_line_parameters(&command_line), Some(parameters));
    }

    #[test]
    fn handles_unquoted_executable_and_missing_parameters() {
        assert_eq!(
            command_line_parameters(r"C:\MXU\mxu.exe --autostart"),
            Some("--autostart")
        );
        assert_eq!(command_line_parameters(r"C:\MXU\mxu.exe"), None);
        assert_eq!(
            command_line_parameters("\"C:\\Program Files\\MXU\\mxu.exe\" \t"),
            None
        );
    }
}
