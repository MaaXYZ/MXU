//! WebView2 安装状态检测（注册表 + DLL）

use std::path::PathBuf;

use mxu_lib::early_log;
use winsafe::co::{KEY, REG_OPTION, RRF};
use winsafe::{GetSystemDirectory, GetSystemWow64Directory, RegistryValue, HKEY};

use super::LOG_TARGET;

/// 使用 Win32 API 获取系统目录路径
fn get_system_directory() -> Option<PathBuf> {
    GetSystemDirectory().map(PathBuf::from).ok()
}

/// 使用 Win32 API 获取 SysWOW64 目录路径
fn get_system_wow64_directory() -> Option<PathBuf> {
    GetSystemWow64Directory().map(PathBuf::from).ok()
}

/// 检测 WebView2 是否已安装（注册表 + DLL 双重检测）
///
/// 根据微软官方文档，检查 pv (REG_SZ) 注册表值：
/// - HKLM 用于 per-machine 安装（管理员权限安装）
/// - HKCU 用于 per-user 安装（标准用户权限安装）
/// - pv 值必须存在且不为空、不为 "0.0.0.0"
///
/// 参考: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution#detect-if-a-suitable-webview2-runtime-is-already-installed
pub fn is_webview2_installed() -> bool {
    // // 测试：强制视为未安装，以调试下载/安装流程。调试完请删除或注释下面这行。
    // return false;

    let registry_locations: &[(HKEY, &str)] = &[
        (
            HKEY::LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
        (
            HKEY::LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
        (
            HKEY::CURRENT_USER,
            r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
    ];

    let mut registry_found = false;
    let mut runtime_found = false;
    for (root, path) in registry_locations {
        let result = root.RegOpenKeyEx(Some(path), REG_OPTION::NoValue, KEY::READ);
        if let Ok(hkey) = result {
            let value_result = hkey.RegGetValue(None, Some("pv"), RRF::RT_REG_SZ);
            if let Ok(RegistryValue::Sz(version)) = value_result {
                if !version.is_empty() && version != "0.0.0.0" {
                    registry_found = true;
                    // 注册表残留但运行时文件已被删除时，继续检查其他位置
                    if check_runtime_files(&hkey, *root == HKEY::CURRENT_USER, path, &version) {
                        runtime_found = true;
                        break;
                    }
                }
            }
        }
    }

    if !registry_found {
        early_log::info(LOG_TARGET, "注册表中未找到 WebView2 Runtime 的 pv");
        return false;
    }

    if !runtime_found {
        early_log::warn(
            LOG_TARGET,
            "注册表登记了 WebView2 Runtime，但运行时文件不存在，视为未安装",
        );
        return false;
    }

    let mut dll_paths = Vec::new();
    if let Some(sys_dir) = get_system_directory() {
        dll_paths.push(sys_dir.join("WebView2Loader.dll"));
    }
    if let Some(wow64_dir) = get_system_wow64_directory() {
        dll_paths.push(wow64_dir.join("WebView2Loader.dll"));
    }
    let loader_dll = dll_paths.iter().find(|p| p.exists());
    early_log::info(
        LOG_TARGET,
        &format!("系统 WebView2Loader.dll: {:?}", loader_dll),
    );
    if loader_dll.is_some() {
        return true;
    }

    registry_found
}

/// 检查 pv 对应版本目录下的 msedgewebview2.exe 是否存在，并记录注册表命中位置。
/// 注册表仍在但运行时文件缺失时，WebView2 创建会无响应，此时返回 false。
/// 无法确定安装目录时返回 true，沿用注册表结果。
fn check_runtime_files(hkey: &HKEY, per_user: bool, key_path: &str, version: &str) -> bool {
    // 优先使用注册表登记的安装目录，未登记时按默认安装位置推断
    let location = match hkey.RegGetValue(None, Some("location"), RRF::RT_REG_SZ) {
        Ok(RegistryValue::Sz(location)) if !location.is_empty() => Some(PathBuf::from(location)),
        _ => {
            let base = if per_user {
                std::env::var_os("LOCALAPPDATA")
            } else {
                std::env::var_os("ProgramFiles(x86)")
            };
            base.map(|base| {
                PathBuf::from(base)
                    .join("Microsoft")
                    .join("EdgeWebView")
                    .join("Application")
            })
        }
    };
    let runtime_exe = location.map(|dir| dir.join(version).join("msedgewebview2.exe"));
    let exists = runtime_exe.as_ref().map(|exe| exe.exists());

    let msg = format!(
        "系统 WebView2 注册表命中: {} pv={} runtime_exe={:?} exists={:?}",
        key_path, version, runtime_exe, exists
    );
    if exists == Some(false) {
        early_log::warn(LOG_TARGET, &msg);
    } else {
        early_log::info(LOG_TARGET, &msg);
    }

    exists != Some(false)
}

/// 检测 WebView2 是否被用户或组策略禁用
///
/// 检查以下注册表位置：
/// - HKCU\Software\Policies\Microsoft\Edge\WebView2\BrowserExecutableFolder
/// - HKLM\Software\Policies\Microsoft\Edge\WebView2\BrowserExecutableFolder
/// - HKCU\Software\Microsoft\Edge\WebView2\BrowserExecutableFolder (设置为空字符串表示禁用)
///
/// 返回 Some(reason) 如果被禁用，None 如果未被禁用
pub fn is_webview2_disabled() -> Option<String> {
    // // 测试：强制视为已禁用，以调试下载/安装流程。调试完请删除或注释下面这行。
    // return Some("Test Disable".to_string());

    // 检查组策略禁用（通过 BrowserExecutableFolder 设置为特定值或空）
    // 参考: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution#detect-if-a-suitable-webview2-runtime-is-already-installed

    // 检查 HKCU 和 HKLM 下的策略设置
    let policy_paths = [
        (
            HKEY::CURRENT_USER,
            r"Software\Policies\Microsoft\Edge\WebView2",
        ),
        (
            HKEY::LOCAL_MACHINE,
            r"Software\Policies\Microsoft\Edge\WebView2",
        ),
    ];

    for (root, path) in &policy_paths {
        let result = root.RegOpenKeyEx(Some(path), REG_OPTION::NoValue, KEY::READ);

        if let Ok(hkey) = result {
            // 检查 BrowserExecutableFolder 值 - 如果设置为空字符串，表示禁用
            let value_result =
                hkey.RegGetValue(None, Some("BrowserExecutableFolder"), RRF::RT_REG_SZ);

            if let Ok(RegistryValue::Sz(value)) = value_result {
                // 如果值为空字符串，表示通过策略禁用了 WebView2
                if value.is_empty() {
                    return Some("通过组策略禁用 (BrowserExecutableFolder 为空)".to_string());
                }
            }

            // 检查 ReleaseChannelPreference 或其他禁用标志
            let dword_result =
                hkey.RegGetValue(None, Some("ReleaseChannelPreference"), RRF::RT_REG_DWORD);

            // 值为 0 可能表示禁用了 Evergreen WebView2
            if let Ok(RegistryValue::Dword(dword_value)) = dword_result {
                if dword_value == 0 {
                    // 这不一定表示完全禁用，只是偏好设置，继续检查其他项
                }
            }
        }
    }

    // 检查 Windows 功能中 WebView2 是否被禁用
    // 通过检查 Windows 可选功能状态
    let feature_paths = [(
        HKEY::LOCAL_MACHINE,
        r"SOFTWARE\Policies\Microsoft\EdgeWebView",
    )];

    for (root, path) in &feature_paths {
        let result = root.RegOpenKeyEx(Some(path), REG_OPTION::NoValue, KEY::READ);

        if let Ok(hkey) = result {
            // 检查 Enabled 值
            let value_result = hkey.RegGetValue(None, Some("Enabled"), RRF::RT_REG_DWORD);

            if let Ok(RegistryValue::Dword(dword_value)) = value_result {
                if dword_value == 0 {
                    return Some("WebView2 已被组策略禁用".to_string());
                }
            }
        }
    }

    // 检查 IFEO (Image File Execution Options) 禁用
    // Edge Blocker v2.0 等工具使用这种方式禁用 Edge/WebView2
    // 通过设置 Debugger 值来阻止进程启动
    // 注意：我们只检查 WebView2 进程，不检查 Edge 浏览器进程
    let ifeo_targets = [("msedgewebview2.exe", "WebView2 进程 (msedgewebview2.exe)")];

    for (exe_name, display_name) in &ifeo_targets {
        let ifeo_path = format!(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\{}",
            exe_name
        );
        let result =
            HKEY::LOCAL_MACHINE.RegOpenKeyEx(Some(&ifeo_path), REG_OPTION::NoValue, KEY::READ);

        if let Ok(hkey) = result {
            // 检查是否存在 Debugger 值（用于阻止进程启动）
            let value_result = hkey.RegGetValue(None, Some("Debugger"), RRF::RT_REG_SZ);

            if let Ok(RegistryValue::Sz(debugger_value)) = value_result {
                // 存在 Debugger 值，表示进程被 IFEO 拦截
                if !debugger_value.is_empty() {
                    // 如果 Debugger 值不为空，说明被拦截了
                    return Some(format!(
                        "{} 已被 IFEO 禁用\r\n(可能使用了 Edge Blocker 等工具)",
                        display_name
                    ));
                }
            }
        }
    }

    None
}
