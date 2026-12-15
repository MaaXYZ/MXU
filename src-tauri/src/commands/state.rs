//! 状态查询命令
//!
//! 提供实例状态和缓存数据查询功能

use log::debug;
use std::collections::HashMap;
use std::sync::Arc;

use maa_framework::{controller::Controller, resource::Resource, tasker::Tasker};
use tauri::State;

use super::types::{
    AdbDevice, AllInstanceStates, GamescopeInstance, InstanceRuntime, InstanceState, MaaState,
    TaskRunState, Win32Window,
};

struct InstanceStateSnapshot {
    controller: Option<Controller>,
    resource: Option<Resource>,
    tasker: Option<Tasker>,
    is_running: bool,
    task_run_state: TaskRunState,
}

impl InstanceStateSnapshot {
    fn capture(instance: &mut InstanceRuntime) -> Self {
        let is_running = instance.is_running();
        if !is_running && instance.stop_in_progress {
            instance.stop_in_progress = false;
            instance.stop_started_at = None;
        }

        Self {
            controller: instance.controller.clone(),
            resource: instance.resource.clone(),
            tasker: instance.tasker.clone(),
            is_running,
            task_run_state: instance.task_run_state.clone(),
        }
    }

    // Maa's IPC health queries can wait for an in-flight Provider request. Run
    // these checks on the blocking worker with no MXU state or cache locks held.
    fn resolve(self) -> InstanceState {
        InstanceState {
            connected: self.controller.as_ref().is_some_and(|c| c.connected()),
            resource_loaded: self.resource.as_ref().is_some_and(|r| r.loaded()),
            tasker_inited: self.tasker.as_ref().is_some_and(|t| t.inited()),
            is_running: self.is_running,
            task_run_state: self.task_run_state,
        }
    }
}

/// 获取单个实例的运行时状态
#[tauri::command]
pub async fn maa_get_instance_state(
    state: State<'_, Arc<MaaState>>,
    instance_id: String,
) -> Result<InstanceState, String> {
    debug!(
        "maa_get_instance_state called, instance_id: {}",
        instance_id
    );
    let state = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || {
        let snapshot = {
            let mut instances = state.instances.lock().map_err(|e| e.to_string())?;
            let instance = instances
                .get_mut(&instance_id)
                .ok_or("Instance not found")?;
            InstanceStateSnapshot::capture(instance)
        };
        Ok(snapshot.resolve())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn collect_all_states(
    state: &MaaState,
    mut resolve: impl FnMut(InstanceStateSnapshot) -> InstanceState,
) -> Result<AllInstanceStates, String> {
    let snapshots: Vec<_> = {
        let mut instances = state.instances.lock().map_err(|e| e.to_string())?;
        instances
            .iter_mut()
            .map(|(id, runtime)| (id.clone(), InstanceStateSnapshot::capture(runtime)))
            .collect()
    };
    let (
        cached_adb_devices,
        cached_win32_windows,
        cached_wlroots_sockets,
        cached_gamescope_instances,
    ) = (
        state
            .cached_adb_devices
            .lock()
            .map_err(|e| e.to_string())?
            .clone(),
        state
            .cached_win32_windows
            .lock()
            .map_err(|e| e.to_string())?
            .clone(),
        state
            .cached_wlroots_sockets
            .lock()
            .map_err(|e| e.to_string())?
            .clone(),
        state
            .cached_gamescope_instances
            .lock()
            .map_err(|e| e.to_string())?
            .clone(),
    );
    let instances = snapshots
        .into_iter()
        .map(|(id, snapshot)| (id, resolve(snapshot)))
        .collect();
    Ok(AllInstanceStates {
        instances,
        cached_adb_devices,
        cached_win32_windows,
        cached_wlroots_sockets,
        cached_gamescope_instances,
    })
}

pub(crate) async fn get_all_states(state: Arc<MaaState>) -> Result<AllInstanceStates, String> {
    tokio::task::spawn_blocking(move || collect_all_states(&state, InstanceStateSnapshot::resolve))
        .await
        .map_err(|e| e.to_string())?
}

/// 获取所有实例的状态快照（用于前端启动时恢复状态）
#[tauri::command]
pub async fn maa_get_all_states(
    state: State<'_, Arc<MaaState>>,
) -> Result<AllInstanceStates, String> {
    debug!("maa_get_all_states called");
    get_all_states(Arc::clone(state.inner())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn a_slow_native_state_probe_does_not_lock_other_instances_or_device_caches() {
        let state = Arc::new(MaaState::default());
        let mut child = InstanceRuntime::default();
        child.stop_in_progress = true;
        child.stop_started_at = Some(Instant::now());
        let mut other = InstanceRuntime::default();
        other.task_run_state.overall_status = Some("Running".into());
        other.task_run_state.pending_task_ids.push(42);
        state.instances.lock().unwrap().extend([
            ("child-desktop".into(), child),
            ("independent-tab".into(), other),
        ]);

        let (probe_started, wait_for_probe) = mpsc::channel();
        let (release_probe, wait_for_release) = mpsc::channel();
        let worker_state = Arc::clone(&state);
        let worker = std::thread::spawn(move || {
            let mut probe_started = Some(probe_started);
            collect_all_states(&worker_state, |snapshot| {
                if let Some(started) = probe_started.take() {
                    started.send(()).unwrap();
                    wait_for_release
                        .recv_timeout(Duration::from_secs(3))
                        .unwrap();
                }
                snapshot.resolve()
            })
        });
        wait_for_probe.recv_timeout(Duration::from_secs(3)).unwrap();
        {
            let instances = state
                .instances
                .try_lock()
                .expect("native probe must not hold instances");
            assert!(instances.contains_key("independent-tab"));
            assert!(!instances["child-desktop"].stop_in_progress);
            assert!(instances["child-desktop"].stop_started_at.is_none());
            assert!(state.cached_adb_devices.try_lock().is_ok());
            assert!(state.cached_win32_windows.try_lock().is_ok());
            assert!(state.cached_wlroots_sockets.try_lock().is_ok());
            assert!(state.cached_gamescope_instances.try_lock().is_ok());
        }
        release_probe.send(()).unwrap();
        let snapshot = worker.join().unwrap().unwrap();
        assert!(snapshot.instances["independent-tab"].is_running);
        assert_eq!(
            snapshot.instances["independent-tab"]
                .task_run_state
                .pending_task_ids,
            [42]
        );
        assert!(!snapshot.instances["child-desktop"].is_running);
    }
}

/// 获取缓存的 ADB 设备列表
#[tauri::command]
pub fn maa_get_cached_adb_devices(state: State<Arc<MaaState>>) -> Result<Vec<AdbDevice>, String> {
    debug!("maa_get_cached_adb_devices called");
    let cached = state.cached_adb_devices.lock().map_err(|e| e.to_string())?;
    Ok(cached.clone())
}

/// 获取缓存的 Win32 窗口列表
#[tauri::command]
pub fn maa_get_cached_win32_windows(
    state: State<Arc<MaaState>>,
) -> Result<Vec<Win32Window>, String> {
    debug!("maa_get_cached_win32_windows called");
    let cached = state
        .cached_win32_windows
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(cached.clone())
}

/// 获取缓存的 WlRoots socket 列表
#[tauri::command]
pub fn maa_get_cached_wlroots_sockets(state: State<Arc<MaaState>>) -> Result<Vec<String>, String> {
    debug!("maa_get_cached_wlroots_sockets called");
    let cached = state
        .cached_wlroots_sockets
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(cached.clone())
}

/// 获取缓存的 gamescope 实例列表
#[tauri::command]
pub fn maa_get_cached_gamescope_instances(
    state: State<Arc<MaaState>>,
) -> Result<Vec<GamescopeInstance>, String> {
    debug!("maa_get_cached_gamescope_instances called");
    let cached = state
        .cached_gamescope_instances
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(cached.clone())
}

/// 由前端调用，将已格式化的日志行输出到 stdout
#[tauri::command]
pub fn log_to_stdout(message: String) {
    let timestamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S.%3f");
    for line in message.lines() {
        println!("[{timestamp}] {line}");
    }
}

/// 前端推送一条运行日志到后端缓冲区
#[tauri::command]
pub fn push_log(
    state: State<Arc<MaaState>>,
    instance_id: String,
    entry: super::types::LogEntryDto,
) -> Result<(), String> {
    let mut buffer = state.log_buffer.lock().map_err(|e| e.to_string())?;
    buffer.push(&instance_id, entry);
    Ok(())
}

/// 获取所有实例的运行日志（用于页面刷新后恢复）
#[tauri::command]
pub fn get_all_logs(
    state: State<Arc<MaaState>>,
) -> Result<HashMap<String, Vec<super::types::LogEntryDto>>, String> {
    let buffer = state.log_buffer.lock().map_err(|e| e.to_string())?;
    Ok(buffer
        .get_all()
        .iter()
        .map(|(k, v)| (k.clone(), v.iter().cloned().collect()))
        .collect())
}

/// 清空指定实例的运行日志
#[tauri::command]
pub fn clear_instance_logs(state: State<Arc<MaaState>>, instance_id: String) -> Result<(), String> {
    let mut buffer = state.log_buffer.lock().map_err(|e| e.to_string())?;
    buffer.clear_instance(&instance_id);
    Ok(())
}
