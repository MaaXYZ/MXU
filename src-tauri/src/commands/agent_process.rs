//! Track the process and IPC endpoint across spawn, connect, execution and reaping.
//! The client stays with its owner: a native callback may still be using it at exit.

use super::types::MaaState;
use maa_framework::agent_client::AgentClient;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, ExitStatus};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

const DISCONNECT_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(super) struct AgentRegistry {
    closing: bool,
    children: Vec<Weak<Mutex<Process>>>,
}

impl AgentRegistry {
    pub(super) fn ensure_open(&self) -> Result<(), String> {
        if self.closing {
            return Err("TASKER_STOPPING".into());
        }
        Ok(())
    }

    pub(super) fn register(&mut self, child: Child, identifier: &str) -> AgentChild {
        let child = AgentChild::from(child);
        child.lock().socket = socket_path(identifier);
        self.children.retain(|child| child.strong_count() != 0);
        self.children.push(Arc::downgrade(&child.0));
        child
    }
}

struct Process {
    child: Child,
    socket: Option<PathBuf>,
    closing: bool,
    disconnecting: bool,
}

impl Process {
    fn terminate(&mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            return;
        }
        match self.child.kill() {
            Ok(()) => {
                let _ = self.child.wait();
            }
            Err(e) => log::warn!("Failed to kill agent {}: {e}", self.child.id()),
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // Also covers a cancelled startup future before the batch is attached.
        self.terminate();
    }
}

#[derive(Clone)]
pub struct AgentChild(Arc<Mutex<Process>>);

impl From<Child> for AgentChild {
    fn from(child: Child) -> Self {
        Self(Arc::new(Mutex::new(Process {
            child,
            socket: None,
            closing: false,
            disconnecting: false,
        })))
    }
}

impl AgentChild {
    fn lock(&self) -> MutexGuard<'_, Process> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn id(&self) -> u32 {
        self.lock().child.id()
    }

    pub(super) fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
        self.lock().child.try_wait()
    }

    pub(super) fn terminate(&self) {
        self.lock().terminate();
    }

    pub(super) fn closing(&self) -> bool {
        self.lock().closing
    }
}

// Keep the process registered until both disconnect and client destruction finish.
// MaaFramework can re-bind the endpoint during disconnect, even after the child exits.
pub(super) fn disconnect_clients(clients: Vec<AgentClient>, children: &[AgentChild]) {
    for (i, client) in clients.into_iter().enumerate() {
        let child = children.get(i);
        if let Some(child) = child {
            let mut process = child.lock();
            if process.closing {
                continue;
            }
            process.disconnecting = true;
        }
        if client
            .set_timeout(DISCONNECT_TIMEOUT.as_millis() as i64)
            .is_ok()
        {
            let _ = client.disconnect();
        }
        drop(client);
        if let Some(child) = child {
            let mut process = child.lock();
            process.disconnecting = false;
            // The client has released this name. A future bind may belong to another process.
            process.socket = None;
        }
    }
}

impl MaaState {
    pub fn cleanup_all_agents(&self) {
        let children = {
            let mut agents = self.agents.lock().unwrap_or_else(|e| e.into_inner());
            agents.closing = true;
            agents
                .children
                .iter()
                .filter_map(Weak::upgrade)
                .map(AgentChild)
                .collect::<Vec<_>>()
        };
        for child in &children {
            let mut process = child.lock();
            process.closing = true;
            process.terminate();
        }
        // Wait only for disconnects already in progress, never for connect or task RPCs.
        let deadline = Instant::now() + DISCONNECT_TIMEOUT + Duration::from_millis(250);
        while children.iter().any(|child| child.lock().disconnecting) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        for child in children {
            let mut process = child.lock();
            if let Some(path) = process.socket.take() {
                if let Err(e) = remove_socket(&path) {
                    if e.kind() != io::ErrorKind::NotFound {
                        log::warn!("Failed to remove agent socket {path:?}: {e}");
                        process.socket = Some(path);
                    }
                }
            }
        }
    }
}

fn socket_path(identifier: &str) -> Option<PathBuf> {
    // Numeric ports use TCP. Keep the project-supplied identifier in one filename.
    if identifier.is_empty()
        || identifier.contains(['/', '\\', ':', '\0'])
        || (identifier.bytes().all(|b| b.is_ascii_digit())
            && identifier.parse::<u16>().is_ok_and(|port| port != 0))
    {
        return None;
    }
    // MaaFramework AgentCommon/Transceiver.cpp uses C:/Temp on Windows.
    #[cfg(windows)]
    let dir = PathBuf::from("C:/Temp");
    #[cfg(not(windows))]
    let dir = std::env::temp_dir();
    Some(dir.join(format!("maafw-agent-{identifier}.sock")))
}

#[cfg(unix)]
fn remove_socket(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::FileTypeExt;
    if path.symlink_metadata()?.file_type().is_socket() {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

#[cfg(windows)]
fn remove_socket(path: &Path) -> io::Result<()> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FileAttributeTagInfo, FileDispositionInfo, GetFileInformationByHandleEx,
            SetFileInformationByHandle, DELETE, FILE_ATTRIBUTE_TAG_INFO, FILE_DISPOSITION_INFO,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        },
        System::SystemServices::IO_REPARSE_TAG_AF_UNIX,
    };

    // Check the AF_UNIX tag and mark the same file for deletion. Never follow a link
    // or delete a regular file that has replaced the socket in the shared temp directory.
    let file = std::fs::OpenOptions::new()
        .access_mode(DELETE.0 | FILE_READ_ATTRIBUTES.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)?;
    let handle = HANDLE(file.as_raw_handle());
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: file owns handle throughout both calls. The buffers match the requested classes.
    unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileAttributeTagInfo,
            std::ptr::from_mut(&mut tag).cast(),
            size_of_val(&tag) as u32,
        )
        .map_err(io::Error::other)?;
        if tag.ReparseTag == IO_REPARSE_TAG_AF_UNIX {
            let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
            SetFileInformationByHandle(
                handle,
                FileDispositionInfo,
                std::ptr::from_ref(&disposition).cast(),
                size_of_val(&disposition) as u32,
            )
            .map_err(io::Error::other)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_ipc_identifiers_in_one_filename_have_a_socket() {
        for id in ["", "1", "065535", "../x", r"..\x", "a:b", "bad\0name"] {
            assert_eq!(socket_path(id), None);
        }
        for id in ["0", "65536", "agent_1.v2", "测试-1"] {
            assert!(socket_path(id)
                .unwrap()
                .ends_with(format!("maafw-agent-{id}.sock")));
        }
    }

    #[test]
    fn cleanup_preserves_a_regular_file_with_the_same_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("maafw-agent-abc.sock");
        std::fs::write(&path, b"other file").unwrap();
        remove_socket(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"other file");
    }

    #[test]
    fn shutdown_is_terminal_even_before_the_first_spawn() {
        let state = MaaState::default();
        assert!(state.agents.lock().unwrap().ensure_open().is_ok());
        state.cleanup_all_agents();
        state.cleanup_all_agents();
        assert!(state.agents.lock().unwrap().ensure_open().is_err());
    }
}
