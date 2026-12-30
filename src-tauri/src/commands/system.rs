//! 系统相关命令
//!
//! 提供权限检查、系统信息查询、全局选项设置等功能

use super::maa_agent::{spawn_child_output_reader, AgentOutputBatcher, ChildOutputLog};
use super::types::MaaState;
use super::types::SystemInfo;
use super::types::WebView2DirInfo;
use super::utils::get_maafw_dir;
use clap::Parser;
use log::info;
use log::warn;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::time::sleep;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 标记是否检测到可能缺少 VC++ 运行库
static VCREDIST_MISSING: AtomicBool = AtomicBool::new(false);

/// 设置 VC++ 运行库缺失标记 (供内部调用)
pub fn set_vcredist_missing(missing: bool) {
    VCREDIST_MISSING.store(missing, Ordering::SeqCst);
}

static CLI: OnceLock<Cli> = OnceLock::new();

#[derive(Parser)]
#[command(
    disable_help_flag = true,
    disable_version_flag = true,
    disable_help_subcommand = true,
    ignore_errors = true
)]
pub struct Cli {
    #[arg(long)]
    pub autostart: bool,
    #[arg(short = 'h', long)]
    pub help: bool,
    #[arg(short = 'i', long = "instance")]
    pub instance: Option<String>,
    #[arg(short = 'q', long = "quit-after-run")]
    pub quit_after_run: bool,
    #[arg(long, hide = true)]
    skip_startup_tasks: bool,
}

pub fn init_cli() -> &'static Cli {
    CLI.get_or_init(|| {
        let cli = Cli::parse();
        if cli.help {
            #[cfg(windows)]
            let attach = winsafe::AttachConsole(winsafe::PidParent::Parent);

            print!("{}", get_cli_help_text());

            use std::io::Write;
            let _ = std::io::stdout().flush();

            #[cfg(windows)]
            if attach.is_ok() {
                let _ = winsafe::FreeConsole();
            };

            std::process::exit(0);
        }
        cli
    })
}

fn get_cli_help_text() -> String {
    let exe_name = std::env::current_exe()
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "mxu".to_string());

    format!(
        "\
MXU 命令行参数

用法:
  {exe_name} [参数]

参数:
  -h, --help
      显示本帮助并退出

  --autostart
      以开机自启动模式运行，并触发自动执行逻辑
      通常由 MXU 创建的系统自启动任务自动传入

  -i, --instance <实例名>
      指定自动执行时使用的实例名
      仅在 --autostart 模式下生效
      也支持 -i=<实例名> 与 --instance=<实例名> 写法

  -q, --quit-after-run
      当本次启动实际触发自动执行后，在任务完成时自动退出

示例:
  {exe_name} --autostart --instance \"日常任务\"
  {exe_name} --autostart -i \"日常任务\" --quit-after-run
"
    )
}

/// 获取宿主机架构（macOS 上优先识别真实硬件架构，避免 Rosetta 误判）
fn detect_host_arch() -> String {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::ptr;

        unsafe {
            let name = CString::new("hw.optional.arm64").expect("valid sysctl name");
            let mut value: libc::c_int = 0;
            let mut size = std::mem::size_of::<libc::c_int>() as libc::size_t;

            if libc::sysctlbyname(
                name.as_ptr(),
                &mut value as *mut _ as *mut libc::c_void,
                &mut size,
                ptr::null_mut(),
                0,
            ) == 0
            {
                return if value == 1 {
                    "arm64".to_string()
                } else {
                    "x86_64".to_string()
                };
            }
        }
    }

    std::env::consts::ARCH.to_string()
}

/// 检查当前进程是否以管理员权限运行
#[tauri::command]
pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        use winsafe::co::{TOKEN, TOKEN_INFORMATION_CLASS};
        use winsafe::{TokenInfo, HPROCESS};

        if let Ok(token_handle) = HPROCESS::GetCurrentProcess().OpenProcessToken(TOKEN::QUERY) {
            let result = token_handle.GetTokenInformation(TOKEN_INFORMATION_CLASS::Elevation);
            if let Ok(TokenInfo::Elevation(elevation)) = result {
                elevation.TokenIsElevated()
            } else {
                false
            }
        } else {
            false
        }
    }

    #[cfg(not(windows))]
    {
        // 非 Windows 平台：检查是否为 root
        unsafe { libc::geteuid() == 0 }
    }
}

/// 检查当前 Windows 工作站是否处于锁屏状态（仅 Windows 生效，其他平台恒为 false）
///
/// 原理：锁屏时输入桌面会切换到 Winlogon 安全桌面，普通用户进程无法打开该桌面，
/// `OpenInputDesktop` 返回 Err；未锁屏时可正常打开 "Default" 输入桌面。
#[tauri::command]
pub fn is_workstation_locked() -> bool {
    #[cfg(windows)]
    {
        use winsafe::co::DESKTOP_RIGHTS;
        use winsafe::HDESK;

        match HDESK::OpenInputDesktop(None, false, DESKTOP_RIGHTS::READOBJECTS) {
            Ok(_) => false,
            Err(_) => true,
        }
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// 启动任务在权限提示中被取消，没有进入提交队列。
#[tauri::command]
pub fn cancel_startup_tasks(state: State<'_, Arc<MaaState>>) {
    state.startup_tasks_consumed.store(true, Ordering::Release);
}

/// 以管理员权限重启应用
#[tauri::command]
pub fn restart_as_admin(app_handle: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::Manager;

        let maa_state = app_handle.state::<Arc<MaaState>>();
        let mut restarting = maa_state.begin_admin_restart()?;
        let exe_path = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {}", e))?;
        let skip_startup_tasks = maa_state.startup_tasks_consumed.load(Ordering::Acquire)
            && !should_skip_startup_tasks();

        info!("restart_as_admin: restarting with admin privileges");

        let result = crate::elevation::relaunch_as_admin(&exe_path, skip_startup_tasks);

        // ShellExecuteEx 返回 Result：Ok 表示成功，Err 表示失败
        if let Err(e) = result {
            // 提权失败，当前进程继续运行，重新获取单实例锁
            if !crate::single_instance::reacquire() {
                warn!("restart_as_admin: 重新获取单实例锁失败，当前进程已无单实例保护");
            }
            Err(format!("以管理员身份启动失败: 错误码 {}", e.raw()))
        } else {
            *restarting = true;
            drop(restarting);
            info!("restart_as_admin: new process started, exiting current");
            // 退出当前进程
            app_handle.exit(0);
            Ok(())
        }
    }

    #[cfg(not(windows))]
    {
        let _ = app_handle;
        Err("此功能仅在 Windows 上可用".to_string())
    }
}

/// 设置全局选项 - 保存调试图像
#[tauri::command]
pub fn maa_set_save_draw(enabled: bool) -> Result<bool, String> {
    maa_framework::set_save_draw(enabled)
        .map(|_| {
            info!("保存调试图像: {}", if enabled { "启用" } else { "禁用" });
            true
        })
        .map_err(|e| format!("设置保存调试图像失败: {}", e))
}

/// 打开文件（使用系统默认程序）
#[tauri::command]
pub async fn open_file(file_path: String) -> Result<(), String> {
    info!("open_file: {}", file_path);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        Command::new("cmd")
            .args(["/c", "start", "", &file_path])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        Command::new("open")
            .arg(&file_path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        use std::process::Command;
        Command::new("xdg-open")
            .arg(&file_path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    Ok(())
}

/// 运行程序并等待其退出
#[tauri::command]
pub async fn run_and_wait(file_path: String) -> Result<i32, String> {
    info!("run_and_wait: {}", file_path);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        let status = Command::new(&file_path)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Failed to run file: {}", e))?;

        let exit_code = status.code().unwrap_or(-1);
        info!("run_and_wait finished with exit code: {}", exit_code);
        Ok(exit_code)
    }

    #[cfg(not(windows))]
    {
        let _ = file_path;
        Err("run_and_wait is only supported on Windows".to_string())
    }
}

/// 将裸程序名按 PATH（Windows 还含 PATHEXT）解析为可执行文件路径；
/// 带路径的输入原样返回。
fn resolve_program_path(program: &str) -> std::path::PathBuf {
    use std::path::{Component, Path, PathBuf};

    let path = PathBuf::from(program);
    let mut components = Path::new(program).components();
    let is_bare_name = matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    );
    if !is_bare_name {
        return path;
    }

    let Some(path_var) = std::env::var_os("PATH") else {
        return path;
    };
    find_program_in_path(program, &path_var).unwrap_or(path)
}

fn find_program_in_path(program: &str, path_var: &std::ffi::OsStr) -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    let extensions: Vec<String> = {
        let pathext =
            std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        std::iter::once(String::new())
            .chain(
                pathext
                    .split(';')
                    .filter(|ext| !ext.is_empty())
                    .map(str::to_string),
            )
            .collect()
    };

    for dir in std::env::split_paths(path_var) {
        #[cfg(windows)]
        {
            for ext in &extensions {
                let candidate = dir.join(format!("{program}{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }

        #[cfg(not(windows))]
        {
            let candidate = dir.join(program);
            if let Ok(metadata) = candidate.metadata() {
                if metadata.is_file() {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        if metadata.permissions().mode() & 0o111 == 0 {
                            continue;
                        }
                    }
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// 检查指定程序是否正在运行（通过完整路径比较，避免同名程序误判）
/// 公共工具函数，可被其他模块调用
pub fn check_process_running(program: &str) -> bool {
    let resolved_path = resolve_program_path(program);

    // 尝试规范化路径用于精确比较
    let canonical_target = resolved_path
        .canonicalize()
        .unwrap_or_else(|_| resolved_path.clone());

    // 提取文件名用于 Windows 下的初步筛选
    #[cfg(windows)]
    let file_name = match resolved_path.file_name() {
        Some(name) => name.to_string_lossy().to_string(),
        None => {
            warn!(
                "check_process_running: cannot extract filename from '{}'",
                program
            );
            return false;
        }
    };

    #[cfg(windows)]
    {
        use winsafe::co::{PROCESS, PROCESS_NAME, TH32CS};
        use winsafe::{HPROCESS, HPROCESSLIST};

        let file_name_lower = file_name.to_lowercase();
        let target_lower = canonical_target.to_string_lossy().to_lowercase();

        let mut snapshot = match HPROCESSLIST::CreateToolhelp32Snapshot(TH32CS::SNAPPROCESS, None) {
            Ok(h) => h,
            Err(e) => {
                log::error!(
                    "check_process_running: CreateToolhelp32Snapshot failed: {}",
                    e
                );
                return false;
            }
        };
        for process_result in snapshot.iter_processes() {
            if let Ok(entry) = process_result {
                if entry.szExeFile().to_lowercase() == file_name_lower {
                    if let Ok(process) = HPROCESS::OpenProcess(
                        PROCESS::QUERY_LIMITED_INFORMATION,
                        false,
                        entry.th32ProcessID,
                    ) {
                        if let Ok(running_path) =
                            process.QueryFullProcessImageName(PROCESS_NAME::WIN32)
                        {
                            let running_canonical = std::path::PathBuf::from(&running_path)
                                .canonicalize()
                                .map(|p| p.to_string_lossy().to_lowercase())
                                .unwrap_or_else(|_| running_path.to_lowercase());

                            if running_canonical == target_lower {
                                info!(
                                    "check_process_running: '{}' -> true (matched: {})",
                                    program, running_path
                                );
                                return true;
                            }
                        }
                    }
                }
            } else {
                break;
            }
        }

        info!("check_process_running: '{}' -> false", program);
        false
    }

    #[cfg(target_os = "linux")]
    {
        // 遍历 /proc/<pid>/exe 读取真实可执行路径进行比较
        if let Ok(proc_dir) = std::fs::read_dir("/proc") {
            for entry in proc_dir.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if !name_str.chars().all(|c| c.is_ascii_digit()) {
                    continue;
                }

                let exe_link = entry.path().join("exe");
                if let Ok(resolved) = std::fs::read_link(&exe_link) {
                    let canonical = resolved.canonicalize().unwrap_or(resolved);
                    if canonical == canonical_target {
                        info!(
                            "check_process_running: '{}' -> true (pid: {})",
                            program, name_str
                        );
                        return true;
                    }
                }
            }
        }

        info!("check_process_running: '{}' -> false", program);
        false
    }

    #[cfg(target_os = "macos")]
    {
        // macOS 没有 /proc，通过 libproc API 获取每个进程的可执行路径进行比较
        extern "C" {
            fn proc_listallpids(buffer: *mut i32, buffersize: i32) -> i32;
            fn proc_pidpath(pid: i32, buffer: *mut u8, buffersize: u32) -> i32;
        }

        unsafe {
            // proc_listallpids 返回填入的 PID 数量。
            // 从合理初始容量开始，若缓冲区不足则扩容重试，避免多余的探测调用。
            let mut capacity = 1024usize;
            let num_pids;
            let mut pids;
            loop {
                pids = vec![0i32; capacity];
                let buf_size = (capacity * std::mem::size_of::<i32>()) as i32;
                let actual = proc_listallpids(pids.as_mut_ptr(), buf_size);
                if actual <= 0 {
                    info!(
                        "check_process_running: '{}' -> false (list failed)",
                        program
                    );
                    return false;
                }
                if actual as usize >= capacity {
                    // 缓冲区已满，可能被截断，扩容后重试
                    capacity *= 2;
                    continue;
                }
                num_pids = actual as usize;
                break;
            }

            // PROC_PIDPATHINFO_MAXSIZE = 4096
            let mut path_buf = [0u8; 4096];

            for &pid in &pids[..num_pids] {
                if pid == 0 {
                    continue;
                }

                let ret = proc_pidpath(pid, path_buf.as_mut_ptr(), path_buf.len() as u32);
                if ret <= 0 {
                    continue;
                }

                if let Ok(path_str) = std::str::from_utf8(&path_buf[..ret as usize]) {
                    let pid_path = std::path::PathBuf::from(path_str);
                    let canonical = pid_path.canonicalize().unwrap_or(pid_path);
                    if canonical == canonical_target {
                        info!(
                            "check_process_running: '{}' -> true (pid: {})",
                            program, pid
                        );
                        return true;
                    }
                }
            }
        }

        info!("check_process_running: '{}' -> false", program);
        false
    }
}

/// Tauri 命令：检查指定程序是否正在运行
/// program: 程序的绝对路径
#[tauri::command]
pub fn is_process_running(program: String) -> bool {
    check_process_running(&program)
}

/// 根据窗口句柄获取对应进程的可执行文件路径
#[tauri::command]
pub fn get_process_path_from_hwnd(hwnd: u64) -> Result<String, String> {
    #[cfg(windows)]
    {
        use winsafe::co::{PROCESS, PROCESS_NAME};
        use winsafe::{HPROCESS, HWND};

        if hwnd == 0 {
            return Err("Invalid window handle (null)".to_string());
        }

        let hwnd = unsafe { HWND::from_ptr(hwnd as *mut _) };
        let (_, pid) = hwnd.GetWindowThreadProcessId();

        if pid == 0 {
            return Err("PID is 0".to_string());
        }

        let process = HPROCESS::OpenProcess(PROCESS::QUERY_LIMITED_INFORMATION, false, pid)
            .map_err(|e| format!("OpenProcess failed: {}", e))?;

        let path = process
            .QueryFullProcessImageName(PROCESS_NAME::WIN32)
            .map_err(|e| format!("QueryFullProcessImageName failed: {}", e))?;

        info!(
            "get_process_path_from_hwnd: hwnd={} pid={} path={}",
            hwnd, pid, path
        );
        Ok(path)
    }

    #[cfg(not(windows))]
    {
        let _ = hwnd;
        Err("This command is only available on Windows".to_string())
    }
}

/// Run pre-action (launch program and optionally wait for exit)
/// program: 程序路径
/// args: 附加参数（空格分隔）
/// cwd: 工作目录（可选，默认为程序所在目录）
/// wait_for_exit: 是否等待进程退出
#[tauri::command]
pub fn set_pre_action_stop(
    state: State<Arc<MaaState>>,
    instance_id: String,
    stop: bool,
) -> Result<(), String> {
    state.pre_action_stop_requests.set(instance_id, stop);
    Ok(())
}

#[tauri::command]
pub async fn run_action(
    state: State<'_, Arc<MaaState>>,
    instance_id: String,
    program: String,
    args: String,
    cwd: Option<String>,
    wait_for_exit: bool,
    use_cmd: Option<bool>,
) -> Result<i32, String> {
    let _start = state.prevent_admin_restart()?;
    let use_cmd = use_cmd.unwrap_or(false);

    info!(
        "run_action: instance_id={}, program={}, args={}, wait={}, use_cmd={}",
        instance_id, program, args, wait_for_exit, use_cmd
    );

    // 使用 shell 语义解析参数至数组（支持引号）
    let args_vec: Vec<String> = if args.trim().is_empty() {
        vec![]
    } else {
        shell_words::split(&args).map_err(|e| format!("Failed to parse args: {}", e))?
    };

    let mut cmd = super::utils::build_launch_command(&program, &args_vec, use_cmd);

    // 设置工作目录
    if let Some(ref dir) = cwd {
        cmd.current_dir(dir);
    } else {
        // 默认使用程序所在目录作为工作目录
        if let Some(parent) = std::path::Path::new(&program).parent() {
            if parent.exists() {
                cmd.current_dir(parent);
            }
        }
    }

    if wait_for_exit {
        let stop = state.pre_action_stop_requests.subscribe(&instance_id);
        if *stop.borrow() {
            return Err("MXU_PRE_ACTION_CANCELLED".to_string());
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to run action: {} - {}", program, e))?;

        loop {
            if let Some(status) = child
                .try_wait()
                .map_err(|e| format!("Failed to wait action: {} - {}", program, e))?
            {
                let exit_code = status.code().unwrap_or(-1);
                info!("run_action finished with exit code: {}", exit_code);
                return Ok(exit_code);
            }

            if *stop.borrow() {
                info!("run_action wait cancelled by stop request: {}", instance_id);
                // 停止只中断等待，不强制终止前置程序；交给后台线程 wait 以避免子进程泄漏。
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Err("MXU_PRE_ACTION_CANCELLED".to_string());
            }

            sleep(Duration::from_millis(100)).await;
        }
    } else {
        // 不等待，启动后立即返回
        cmd.spawn()
            .map_err(|e| format!("Failed to spawn action: {} - {}", program, e))?;

        info!("run_action spawned (not waiting)");
        Ok(0) // 不等待时返回 0
    }
}

/// 执行 PI v2.7.0 pretask（预任务）外部程序，在连接 Controller 前调用。
///
/// 与 `run_action` 不同：`args` 直接以数组形式传入，不做 shell 分词，从而完整保留
/// 由 option 序列化得到的单行紧凑 JSON 参数（含引号、花括号）。始终等待进程退出，
/// 并复用 `pre_action_stop_requests` 支持前置阶段的取消。
/// 标准输出与 Agent 一致：写入日志文件并显示在日志面板。
#[tauri::command]
pub async fn run_pretask(
    app: tauri::AppHandle,
    state: State<'_, Arc<MaaState>>,
    instance_id: String,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<i32, String> {
    run_pretask_impl(app, &state, instance_id, program, args, cwd).await
}

pub async fn run_pretask_impl(
    app: tauri::AppHandle,
    state: &Arc<MaaState>,
    instance_id: String,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<i32, String> {
    let _start = state.prevent_admin_restart()?;
    info!(
        "run_pretask: instance_id={}, program={}, arg_count={}, cwd={:?}",
        instance_id,
        program,
        args.len(),
        cwd
    );

    // Windows 下相对可执行路径会相对“父进程当前目录”解析，而非下方设置的 `current_dir`，
    // 因此必须先基于 cwd 把相对 exec（如 `agent/go-service`）拼成绝对路径，复用 Agent
    // 启动时相同的解析逻辑，避免出现“系统找不到指定的路径 (os error 3)”。
    let resolved_program = match cwd {
        Some(ref dir) => super::maa_agent::resolve_child_exec_path(&program, dir)
            .to_string_lossy()
            .into_owned(),
        None => program.clone(),
    };

    let mut cmd = super::utils::build_launch_command(&resolved_program, &args, false);
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        // 与 Agent 使用同一个数据目录，项目侧据此读写缓存与状态。
        .env(
            "PI_USER_DATA_DIR",
            super::utils::resolve_user_data_dir()?
                .to_string_lossy()
                .to_string(),
        );

    // pretask 由项目声明、输出由 MXU 接管，与 Agent 一样隐藏控制台窗口
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    // 设置工作目录
    if let Some(ref dir) = cwd {
        cmd.current_dir(dir);
    } else if let Some(parent) = std::path::Path::new(&program).parent() {
        if parent.exists() {
            cmd.current_dir(parent);
        }
    }

    let stop = state.pre_action_stop_requests.subscribe(&instance_id);
    if *stop.borrow() {
        return Err("MXU_PRE_ACTION_CANCELLED".to_string());
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to run pretask: {} - {}", program, e))?;

    let log_tag = format!(
        "pretask:{}",
        std::path::Path::new(&program)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| program.clone())
    );
    // 文件名带时间戳，避免 PID 复用时追加到旧日志
    let log_file = ChildOutputLog::new(&format!(
        "mxu-pretask-{}-{}.log",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        child.id()
    ));
    let output_batcher = AgentOutputBatcher::new(app, instance_id.clone());
    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        readers.push(spawn_child_output_reader(
            stdout,
            "stdout",
            log_tag.clone(),
            log_file.clone(),
            output_batcher.clone(),
        ));
    }
    if let Some(stderr) = child.stderr.take() {
        readers.push(spawn_child_output_reader(
            stderr,
            "stderr",
            log_tag,
            log_file,
            output_batcher.clone(),
        ));
    }

    let mut kill_requested = false;
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|e| format!("Failed to wait pretask: {} - {}", program, e))?
        {
            let exit_code = status.code().unwrap_or(-1);
            info!("run_pretask finished with exit code: {}", exit_code);

            // 等输出读完再返回，保证失败原因先于退出码显示；
            // 子孙进程可能继承管道导致迟迟不关闭，因此设置等待上限
            let deadline = Instant::now() + Duration::from_secs(2);
            while readers.iter().any(|r| !r.is_finished()) && Instant::now() < deadline {
                sleep(Duration::from_millis(20)).await;
            }
            output_batcher.flush();

            if *stop.borrow() {
                return Err("MXU_PRE_ACTION_CANCELLED".to_string());
            }
            return Ok(exit_code);
        }

        if !kill_requested && *stop.borrow() {
            info!(
                "run_pretask wait cancelled by stop request: {}",
                instance_id
            );
            // pretask 由项目声明、受 MXU 管理，与前置程序不同，停止时直接终止，避免其在后台继续操作
            if let Err(e) = child.kill() {
                // The process can exit between try_wait and kill.
                if !matches!(child.try_wait(), Ok(Some(_))) {
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                    return Err(format!("Failed to kill pretask {}: {}", program, e));
                }
            }
            kill_requested = true;
        }

        sleep(Duration::from_millis(100)).await;
    }
}

/// 重新尝试加载 MaaFramework 库
#[tauri::command]
pub async fn retry_load_maa_library() -> Result<String, String> {
    info!("retry_load_maa_library");

    let maafw_dir = get_maafw_dir()?;
    if !maafw_dir.exists() {
        return Err("MaaFramework directory not found".to_string());
    }

    // Load library
    #[cfg(windows)]
    let dll_path = maafw_dir.join("MaaFramework.dll");
    #[cfg(target_os = "macos")]
    let dll_path = maafw_dir.join("libMaaFramework.dylib");
    #[cfg(target_os = "linux")]
    let dll_path = maafw_dir.join("libMaaFramework.so");

    maa_framework::load_library(&dll_path).map_err(|e| e.to_string())?;

    let version = maa_framework::maa_version().to_string();
    info!("MaaFramework loaded successfully, version: {}", version);

    Ok(version)
}

/// 检查是否检测到 VC++ 运行库缺失（检查后自动清除标记）
#[tauri::command]
pub fn check_vcredist_missing() -> bool {
    let missing = VCREDIST_MISSING.swap(false, Ordering::SeqCst);
    if missing {
        info!("VC++ runtime missing detected, notifying frontend");
    }
    missing
}

/// 检查本次启动是否来自开机自启动（通过 --autostart 参数判断）
#[tauri::command]
pub fn is_autostart() -> bool {
    let cli = init_cli();
    cli.autostart && !cli.skip_startup_tasks
}

#[tauri::command]
pub fn should_skip_startup_tasks() -> bool {
    init_cli().skip_startup_tasks
}

/// 获取命令行 -i/--instance 参数指定的启动实例名称
#[tauri::command]
pub fn get_start_instance() -> Option<String> {
    init_cli().instance.clone()
}

/// 检查命令行是否包含 -q/--quit-after-run 参数（任务完成后关闭自身）
#[tauri::command]
pub fn has_quit_after_run_flag() -> bool {
    init_cli().quit_after_run
}

/// 旧版（未区分项目）的自启动计划任务名
#[cfg(windows)]
const LEGACY_AUTOSTART_TASK_NAME: &str = "MXU";

/// 当前项目的自启动计划任务名（`MXU-{项目名}`），启动时由 migrate_legacy_autostart 设置
#[cfg(windows)]
static AUTOSTART_TASK_NAME: OnceLock<String> = OnceLock::new();

#[cfg(windows)]
fn autostart_task_name() -> &'static str {
    AUTOSTART_TASK_NAME
        .get()
        .map(String::as_str)
        .unwrap_or(LEGACY_AUTOSTART_TASK_NAME)
}

/// 确定自启动计划任务名，并自动迁移旧版自启动配置
#[cfg(windows)]
pub fn migrate_legacy_autostart(project_name: Option<&str>) {
    let task_name = match project_name {
        Some(name) if !name.is_empty() => format!("MXU-{}", name),
        _ => LEGACY_AUTOSTART_TASK_NAME.to_string(),
    };
    let _ = AUTOSTART_TASK_NAME.set(task_name);
    let task_name = autostart_task_name();

    // 旧版注册表自启动迁移到任务计划程序
    if has_legacy_registry_autostart() && create_schtask_autostart(true).is_ok() {
        remove_legacy_registry_autostart();
    }
    // 旧版计划任务 "MXU" 迁移到 "MXU-{项目名}"，避免两个任务同时存在
    if task_name != LEGACY_AUTOSTART_TASK_NAME {
        if let Some(legacy_xml) = query_schtask_xml(LEGACY_AUTOSTART_TASK_NAME) {
            // 旧任务启用、而新任务不存在或已禁用时，以旧任务为准重建新任务；
            // 旧任务被用户手动禁用时不新建，保留"已关闭"的状态
            let target_enabled = query_schtask_xml(task_name)
                .map(|xml| schtask_xml_is_enabled(&xml))
                .unwrap_or(false);
            let need_create = schtask_xml_is_enabled(&legacy_xml) && !target_enabled;
            if need_create {
                if let Err(err) = create_schtask_autostart(true) {
                    // 新任务创建失败时保留旧任务，避免丢失自启动
                    warn!("迁移旧版自启动计划任务失败: {}", err);
                    return;
                }
            }
            delete_schtask(LEGACY_AUTOSTART_TASK_NAME);
        }
    }
    // 旧版计划任务可能使用最高权限或缺少交互式运行、启动延迟。
    if let Some(xml) =
        query_schtask_xml(task_name).filter(|xml| schtask_autostart_needs_refresh(xml))
    {
        if let Err(err) = create_schtask_autostart(schtask_xml_is_enabled(&xml)) {
            warn!("重建自启动计划任务失败: {}", err);
        }
    }
}

/// 自启动计划任务的优先级。省略时默认为 7，进程会以低于正常的 CPU、低 I/O、低内存页优先级运行，
/// 并传给它启动的所有子进程；4 与手动启动的进程一致
#[cfg(windows)]
const AUTOSTART_TASK_PRIORITY: &str = "4";

/// 生成自启动计划任务的 XML。命令行参数无法设置优先级，因此用 XML 创建；
/// 未写出的设置均取任务计划程序的默认值，与 `schtasks /create` 创建时一致
#[cfg(windows)]
fn autostart_task_xml(exe: &str, user_sid: &str, enabled: bool) -> String {
    let exe = exe
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger>
      <Delay>PT30S</Delay>
      <UserId>{user_sid}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user_sid}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <Enabled>{enabled}</Enabled>
    <Priority>{AUTOSTART_TASK_PRIORITY}</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>"{exe}"</Command>
      <Arguments>--autostart</Arguments>
    </Exec>
  </Actions>
</Task>
"#
    )
}

#[cfg(windows)]
fn create_schtask_autostart(enabled: bool) -> Result<(), String> {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use winsafe::co::{TOKEN, TOKEN_INFORMATION_CLASS};
    use winsafe::{ConvertSidToStringSid, TokenInfo, HPROCESS};

    // 普通用户仅为自己注册登录触发器，避免使用“任意用户登录”。
    let token = HPROCESS::GetCurrentProcess()
        .OpenProcessToken(TOKEN::QUERY)
        .map_err(|e| e.to_string())?;
    let TokenInfo::User(user) = token
        .GetTokenInformation(TOKEN_INFORMATION_CLASS::User)
        .map_err(|e| e.to_string())?
    else {
        return Err("获取当前用户失败".into());
    };
    let sid = ConvertSidToStringSid(user.User.Sid().ok_or("获取当前用户 SID 失败")?)
        .map_err(|e| e.to_string())?;
    let exe_path = std::env::current_exe().map_err(|e| format!("获取程序路径失败: {}", e))?;
    let xml = autostart_task_xml(&exe_path.to_string_lossy(), &sid, enabled);

    // schtasks 要求 XML 文件为带 BOM 的 UTF-16 LE
    let mut xml_file = tempfile::Builder::new()
        .suffix(".xml")
        .tempfile()
        .map_err(|e| format!("创建计划任务临时文件失败: {}", e))?;
    let mut bytes = vec![0xFF, 0xFE];
    bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
    xml_file
        .write_all(&bytes)
        .and_then(|_| xml_file.flush())
        .map_err(|e| format!("写入计划任务临时文件失败: {}", e))?;
    // 关闭文件句柄再交给 schtasks，否则会因共享冲突无法读取；路径在离开作用域时自动删除
    let xml_path = xml_file.into_temp_path();

    // 触发器：登录后延迟 30 秒再启动，降低桌面会话尚未完全就绪时的白屏/卡死概率
    // 交互式运行：确保进程绑定到用户桌面会话，避免登录早期会话未就绪导致 WebView 白屏
    let output = std::process::Command::new("schtasks")
        .args(["/create", "/tn", autostart_task_name(), "/xml"])
        .arg(&xml_path)
        .arg("/f")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("执行 schtasks 失败: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("创建计划任务失败: {}", stderr));
    }
    Ok(())
}

/// 删除指定计划任务（不存在时忽略）
#[cfg(windows)]
fn delete_schtask(task_name: &str) {
    use std::os::windows::process::CommandExt;
    let result = std::process::Command::new("schtasks")
        .args(["/delete", "/tn", task_name, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match result {
        Ok(o) if o.status.success() => {}
        Ok(o) => warn!(
            "删除计划任务 {} 失败: {}",
            task_name,
            String::from_utf8_lossy(&o.stderr)
        ),
        Err(e) => warn!("删除计划任务 {} 失败: {}", task_name, e),
    }
}

/// 查询计划任务的 XML 定义，任务不存在或查询失败时返回 None
#[cfg(windows)]
fn query_schtask_xml(task_name: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    match std::process::Command::new("schtasks")
        .args(["/query", "/tn", task_name, "/xml"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(o) if o.status.success() => Some(String::from_utf8_lossy(&o.stdout).into_owned()),
        _ => None,
    }
}

#[cfg(windows)]
fn xml_tag_equals(xml: &str, tag: &str, expected: &str) -> bool {
    use regex::Regex;

    let pattern = format!(
        r"(?is)<\s*{}\s*>\s*{}\s*<\s*/\s*{}\s*>",
        regex::escape(tag),
        regex::escape(expected),
        regex::escape(tag)
    );
    Regex::new(&pattern)
        .map(|re| re.is_match(xml))
        .unwrap_or(false)
}

/// 判断计划任务是否处于启用状态
///
/// 任务级启用状态记录在 `<Settings>` 下的 `<Enabled>`，触发器里也有同名标签，
/// 因此只在 `<Settings>` 内判断；缺省视为启用
#[cfg(windows)]
fn schtask_xml_is_enabled(xml: &str) -> bool {
    use regex::Regex;

    let settings = Regex::new(r"(?is)<\s*Settings\s*>(.*?)<\s*/\s*Settings\s*>")
        .ok()
        .and_then(|re| re.captures(xml))
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or("");
    !xml_tag_equals(settings, "Enabled", "false")
}

/// 判断现有 MXU 自启动计划任务是否需要刷新参数
#[cfg(windows)]
fn schtask_autostart_needs_refresh(xml: &str) -> bool {
    let tag_equals = |tag: &str, expected: &str| xml_tag_equals(xml, tag, expected);

    // 最高权限的旧任务即使禁用也要降权，重建时保留原启用状态。
    if tag_equals("RunLevel", "HighestAvailable") {
        return true;
    }
    if !schtask_xml_is_enabled(xml) {
        return false;
    }

    let has_interactive = tag_equals("LogonType", "InteractiveToken");
    let has_delay_30s = tag_equals("Delay", "PT30S");
    // 旧任务没有 Priority 标签（即默认的 7），需要重建
    let has_priority = tag_equals("Priority", AUTOSTART_TASK_PRIORITY);
    !(has_interactive && has_delay_30s && has_priority)
}

#[cfg(all(windows, test))]
#[test]
fn autostart_uses_user_privileges_and_respects_disabled_tasks() {
    use windows::{core::HSTRING, Data::Xml::Dom::XmlDocument, Foundation::PropertyValue};

    let xml = autostart_task_xml(r"C:\A&B\mxu.exe", "S-1-5-21-123", true);
    let doc = XmlDocument::new().unwrap();
    doc.LoadXml(&HSTRING::from(&xml)).unwrap();
    let ns = PropertyValue::CreateString(&HSTRING::from(
        "xmlns:t='http://schemas.microsoft.com/windows/2004/02/mit/task'",
    ))
    .unwrap();
    for xpath in [
        "/t:Task/t:Triggers/t:LogonTrigger/t:UserId",
        "/t:Task/t:Principals/t:Principal/t:UserId",
    ] {
        let ids = doc.SelectNodesNS(&HSTRING::from(xpath), &ns).unwrap();
        assert_eq!(ids.Length().unwrap(), 1, "{xpath}");
        let id = ids.Item(0).unwrap().InnerText().unwrap();
        assert_eq!(id.to_string(), "S-1-5-21-123", "{xpath}");
    }
    assert!(xml.contains(r#"<Command>"C:\A&amp;B\mxu.exe"</Command>"#));
    assert!(xml_tag_equals(&xml, "RunLevel", "LeastPrivilege"));
    assert!(!schtask_autostart_needs_refresh(&xml));
    assert!(!schtask_autostart_needs_refresh(
        &xml.replace("<RunLevel>LeastPrivilege</RunLevel>", "")
    ));
    let legacy = xml.replace("LeastPrivilege", "HighestAvailable");
    assert!(schtask_autostart_needs_refresh(&legacy));
    let disabled = legacy.replace("<Enabled>true", "<Enabled>false");
    assert!(schtask_autostart_needs_refresh(&disabled));
    let refreshed =
        autostart_task_xml("mxu.exe", "S-1-5-21-123", schtask_xml_is_enabled(&disabled));
    assert!(!schtask_xml_is_enabled(&refreshed));
    assert!(xml_tag_equals(&refreshed, "RunLevel", "LeastPrivilege"));
    assert!(!schtask_autostart_needs_refresh(&refreshed));
}

/// 清理旧版注册表自启动条目（tauri-plugin-autostart 遗留）
#[cfg(windows)]
fn remove_legacy_registry_autostart() {
    use winsafe::co::{KEY, REG_OPTION};
    use winsafe::HKEY;

    let key_result = HKEY::CURRENT_USER.RegOpenKeyEx(
        Some(r"Software\Microsoft\Windows\CurrentVersion\Run"),
        REG_OPTION::NoValue,
        KEY::SET_VALUE | KEY::QUERY_VALUE,
    );

    if let Ok(key) = key_result {
        for name in &["mxu", "MXU"] {
            let _ = key.RegDeleteValue(Some(name));
        }
    }
}

/// 检查旧版注册表中是否存在自启动条目
#[cfg(windows)]
fn has_legacy_registry_autostart() -> bool {
    use winsafe::co::{KEY, REG_OPTION};
    use winsafe::HKEY;

    let key_result = HKEY::CURRENT_USER.RegOpenKeyEx(
        Some(r"Software\Microsoft\Windows\CurrentVersion\Run"),
        REG_OPTION::NoValue,
        KEY::QUERY_VALUE,
    );
    if let Ok(key) = key_result {
        ["mxu", "MXU"]
            .iter()
            .any(|name| key.RegQueryValueEx(Some(name)).is_ok())
    } else {
        false
    }
}

/// 通过 Windows 任务计划程序启用当前用户的普通权限开机自启动
#[tauri::command]
pub fn autostart_enable() -> Result<(), String> {
    #[cfg(windows)]
    {
        create_schtask_autostart(true)?;
        remove_legacy_registry_autostart();
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("此功能仅在 Windows 上可用".to_string())
    }
}

/// 通过 Windows 任务计划程序禁用开机自启动
#[tauri::command]
pub fn autostart_disable() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let output = std::process::Command::new("schtasks")
            .args(["/delete", "/tn", autostart_task_name(), "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("执行 schtasks 失败: {}", e))?;
        if !output.status.success() && query_schtask_xml(autostart_task_name()).is_some() {
            return Err(format!(
                "删除计划任务失败: {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        // 清理旧版注册表条目
        remove_legacy_registry_autostart();
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("此功能仅在 Windows 上可用".to_string())
    }
}

/// 查询是否存在自启动（任务计划程序或旧版注册表）
#[tauri::command]
pub fn autostart_is_enabled() -> bool {
    #[cfg(windows)]
    {
        let schtask = query_schtask_xml(autostart_task_name())
            .is_some_and(|xml| schtask_xml_is_enabled(&xml));
        schtask || has_legacy_registry_autostart()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 获取系统架构
#[tauri::command]
pub fn get_arch() -> String {
    detect_host_arch()
}

/// 获取操作系统类型
#[tauri::command]
pub fn get_os() -> String {
    std::env::consts::OS.to_string()
}

/// 获取系统信息
#[tauri::command]
pub fn get_system_info() -> SystemInfo {
    // 获取操作系统名称
    let os = std::env::consts::OS.to_string();

    // 获取操作系统版本
    let info = os_info::get();
    let os_version = format!("{} {}", info.os_type(), info.version());

    // 获取系统架构
    let arch = detect_host_arch();

    // 获取 Tauri 框架版本（来自 Tauri 常量）
    let tauri_version = tauri::VERSION.to_string();

    SystemInfo {
        os,
        os_version,
        arch,
        tauri_version,
    }
}

/// 获取 Web 服务器实际监听端口
///
/// 若服务器尚未完成绑定，最多等待 5 秒后返回（0 表示超时未启动或用户手动禁用）。
#[tauri::command]
pub async fn get_web_server_port() -> u16 {
    if !crate::web_server::is_web_server_enabled() {
        return 0;
    }
    let port = crate::web_server::get_actual_port();
    if port != 0 {
        return port;
    }
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let port = crate::web_server::get_actual_port();
        if port != 0 {
            return port;
        }
    }
    0
}

/// 获取本机局域网 IP（用于 Web UI 显示可访问的地址）
#[tauri::command]
pub fn get_local_lan_ip() -> Option<String> {
    crate::web_server::get_local_ip().map(|s| s.to_string())
}

/// 获取当前使用的 WebView2 目录
#[tauri::command]
pub fn get_webview2_dir() -> WebView2DirInfo {
    if let Ok(folder) = std::env::var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") {
        WebView2DirInfo {
            path: folder,
            system: false,
        }
    } else {
        // 没有设置自定义目录，使用系统 WebView2
        WebView2DirInfo {
            path: String::new(),
            system: true,
        }
    }
}

// 隐藏窗口时 WebKit 可能暂停 JS 计时器。只在 Rust 等到下一个分钟边界，
// 匹配、去重及任务启动仍复用前端同一条路径，不重放已经过去的分钟。
#[cfg(any(target_os = "macos", test))]
fn until_next_minute(unix_ms: i64) -> std::time::Duration {
    std::time::Duration::from_millis(60_000 - unix_ms.rem_euclid(60_000) as u64)
}

#[derive(serde::Serialize)]
pub struct WindowLogicalSize {
    pub width: u32,
    pub height: u32,
}

/// 读取窗口内容区尺寸（逻辑像素），Linux/GTK 下需避开 `inner_size()` 携带的 CSD 装饰尺寸。
#[tauri::command]
pub fn get_window_size(window: tauri::WebviewWindow) -> Result<WindowLogicalSize, String> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;

        let (width, height) = window.gtk_window().map_err(|e| e.to_string())?.size();
        Ok(WindowLogicalSize {
            width: width.max(0) as u32,
            height: height.max(0) as u32,
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let size = window.inner_size().map_err(|e| e.to_string())?;
        let scale_factor = window.scale_factor().map_err(|e| e.to_string())?;
        Ok(WindowLogicalSize {
            width: (size.width as f64 / scale_factor).round() as u32,
            height: (size.height as f64 / scale_factor).round() as u32,
        })
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn wait_for_schedule_minute() {
    // 系统时间可能被手动调整。短间隔核对墙上时间，跨分钟只通知一次。
    let mut now = chrono::Utc::now().timestamp_millis();
    let minute = now.div_euclid(60_000);
    while now.div_euclid(60_000) == minute {
        let delay = until_next_minute(now).min(std::time::Duration::from_secs(15));
        tokio::time::sleep(delay).await;
        now = chrono::Utc::now().timestamp_millis();
    }
}

#[cfg(test)]
#[test]
fn schedule_wait_targets_the_next_wall_clock_minute() {
    assert_eq!(until_next_minute(120_000).as_millis(), 60_000);
    assert_eq!(until_next_minute(137_800).as_millis(), 42_200);
    assert_eq!(until_next_minute(179_999).as_millis(), 1);
}

#[cfg(all(test, unix))]
#[test]
fn find_program_in_path_matches_executables_only() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("mxu-test-tool");
    std::fs::write(&bin, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o644)).unwrap();
    let path_var = dir.path().as_os_str();
    assert!(find_program_in_path("mxu-test-tool", path_var).is_none());

    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(find_program_in_path("mxu-test-tool", path_var), Some(bin));
    assert!(find_program_in_path("mxu-missing-tool", path_var).is_none());
}
