# Native task stop/restart regression (Windows x64)

This regression exercises the production task submission and callback handlers
against a real MaaFramework DLL, using a custom controller instead of a device.
It covers rejected posts, an entirely rejected batch without callbacks, Agent
PostStop, a late stop marker, repeated Stop followed immediately by Start, and
disconnect during Stop (including Stop after the last ordinary callback). It
also covers normal append, a completion worker already pending during append,
Start admission before idle recovery, repeated state reads, and destroy/recreate
with the same instance ID. Child process cleanup is checked with an independent
Windows process handle.

Four additional cases launch the test executable as an Agent through
`start_tasks_impl`. They cover normal Stop and shutdown while a task is running,
while the child is withholding its IPC handshake, and after the instance has
been removed from the registry but before its resources have been released.
Each case uses a separate windowless host and a unique socket under `C:/Temp`.
The test checks that the child exits and the socket disappears. The runner
checks the socket again after the host exits. Use `--agent-only` to run just
these cases.

The suite requires Python 3.12+, the Rust/MSVC toolchain, Windows SDK (`mt.exe`),
WebView2 runtime, cached Cargo dependencies (when using `--offline`), and a
Windows x64 MaaFramework 6 SDK with IPC support. Keep `MaaAgentClient.dll` and
`MaaAgentServer.dll` alongside `MaaFramework.dll`. No device, running MXU, or
frontend build is needed.

From the repository root:

```powershell
python tests/windows/task-stop-lifecycle/run_native.py . C:/SDK/maa/bin/MaaFramework.dll native-stop.log --offline
```

The runner copies the backend to a temporary directory, injects the test there,
and embeds the included Common Controls v6 manifest in a copy of its executable.
This keeps the Wry test host out of ordinary `cargo test` runs. The build has a
10-minute deadline. The queue tests have 60 seconds, and each IPC case has 20
seconds. Controlled children exit within 15 seconds even if an assertion fails.
Cargo artifacts remain under `src-tauri/target/native-stop-lifecycle`.
Use `--target-dir` to reuse another cache. `--ref <commit>` tests the backend
at a specific Git revision.

The fixture invokes native PostStop directly to model Agent-initiated stopping.
The append-await scenario holds the real submission permit and registers native
posts directly to reproduce the state at the end of Agent registration.
The Web polling regressions run separately via `pnpm test`.
