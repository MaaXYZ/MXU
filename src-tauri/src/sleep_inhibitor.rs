//! 任务运行期间阻止系统休眠与息屏
//!
//! 后台线程定时检查是否有实例在运行：有则开启阻止，全部结束后释放。
//! 参考 OBS Studio 的 `os_inhibit_sleep_*`（libobs/util/platform-windows.c）。
//! 目前只实现 Windows。

use std::sync::Arc;
use std::time::Duration;

use crate::commands::MaaState;

const REASON: &str = "MXU is running tasks";
const POLL_INTERVAL: Duration = Duration::from_secs(5);

/// 启动监视线程，应用存活期间一直运行
pub fn spawn_monitor(state: Arc<MaaState>) {
    let spawned = std::thread::Builder::new()
        .name("sleep-inhibitor".into())
        .spawn(move || {
            let mut inhibitor = platform::Inhibitor::new(REASON);
            let mut active = false;
            loop {
                let running = any_instance_running(&state);
                if running != active {
                    inhibitor.set_active(running);
                    log::info!(
                        "[sleep_inhibit] {}",
                        if running {
                            "Tasks running, system sleep and display off inhibited"
                        } else {
                            "No tasks running, sleep inhibition released"
                        }
                    );
                    active = running;
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        });
    if let Err(e) = spawned {
        log::error!("[sleep_inhibit] Failed to spawn monitor thread: {}", e);
    }
}

fn any_instance_running(state: &MaaState) -> bool {
    let instances = state.instances.lock().unwrap_or_else(|e| e.into_inner());
    instances.values().any(|instance| instance.is_running())
}

mod platform {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Power::{
        PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired,
        PowerRequestSystemRequired, PowerSetRequest, POWER_REQUEST_TYPE,
    };
    use windows::Win32::System::Threading::{
        POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
    };

    /// 对应 OBS 的 ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED。
    /// 不加 OBS 的 ES_AWAYMODE_REQUIRED：开启离开模式的机器上它会把睡眠变成离开模式，
    /// 使任务内 MXU_POWER_ACTION 的睡眠/休眠失效。
    /// 用 Power Request 而不是 SetThreadExecutionState：不绑定调用线程，
    /// 且原因会出现在 `powercfg /requests` 中便于排查。
    const REQUEST_TYPES: [POWER_REQUEST_TYPE; 2] =
        [PowerRequestSystemRequired, PowerRequestDisplayRequired];

    pub struct Inhibitor {
        handle: Option<HANDLE>,
    }

    impl Inhibitor {
        pub fn new(reason: &str) -> Self {
            let mut reason_w: Vec<u16> = reason.encode_utf16().chain(Some(0)).collect();
            let context = REASON_CONTEXT {
                Version: 0, // POWER_REQUEST_CONTEXT_VERSION
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: PWSTR(reason_w.as_mut_ptr()),
                },
            };
            let handle = match unsafe { PowerCreateRequest(&context) } {
                Ok(handle) => Some(handle),
                Err(e) => {
                    log::error!("[sleep_inhibit] PowerCreateRequest failed: {}", e);
                    None
                }
            };
            Self { handle }
        }

        pub fn set_active(&mut self, active: bool) {
            let Some(handle) = self.handle else {
                return;
            };
            for request_type in REQUEST_TYPES {
                let result = unsafe {
                    if active {
                        PowerSetRequest(handle, request_type)
                    } else {
                        PowerClearRequest(handle, request_type)
                    }
                };
                if let Err(e) = result {
                    log::warn!(
                        "[sleep_inhibit] Power request {:?} (active={}) failed: {}",
                        request_type,
                        active,
                        e
                    );
                }
            }
        }
    }

    impl Drop for Inhibitor {
        fn drop(&mut self) {
            if let Some(handle) = self.handle.take() {
                let _ = unsafe { CloseHandle(handle) };
            }
        }
    }
}
