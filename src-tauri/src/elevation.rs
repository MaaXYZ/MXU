use std::borrow::Cow;
use std::path::Path;
use winsafe::co::{SEE_MASK, SW};
use winsafe::{ShellExecuteEx, SysResult, SHELLEXECUTEINFO};

const SKIP_STARTUP_TASKS: &str = "--skip-startup-tasks";

pub fn should_elevate_on_startup(elevated: bool) -> bool {
    !elevated && crate::commands::app_config::StartupSettings::get().permission_required
}

/// 新进程启动前释放单实例锁。若用户取消，调用方按当前启动阶段重新获取锁。
pub fn relaunch_as_admin(executable: &Path, skip_startup_tasks: bool) -> SysResult<()> {
    let executable = executable.to_string_lossy();
    let command_line = winsafe::GetCommandLine();
    let parameters = restart_parameters(&command_line, &executable, skip_startup_tasks);
    crate::single_instance::release();
    ShellExecuteEx(&SHELLEXECUTEINFO {
        file: &executable,
        verb: Some("runas"),
        parameters: parameters.as_deref(),
        show: SW::SHOWNORMAL,
        mask: SEE_MASK::NOASYNC | SEE_MASK::FLAG_NO_UI,
        ..Default::default()
    })
    .map(|_| ())
}

fn restart_parameters<'a>(
    command_line: &'a str,
    executable: &str,
    skip_startup_tasks: bool,
) -> Option<Cow<'a, str>> {
    let parameters = command_line_parameters(command_line, executable);
    if skip_startup_tasks {
        return Some(match parameters {
            Some(parameters) => Cow::Owned(format!("{SKIP_STARTUP_TASKS} {parameters}")),
            None => Cow::Borrowed(SKIP_STARTUP_TASKS),
        });
    }
    parameters.map(Cow::Borrowed)
}

fn command_line_parameters<'a>(command_line: &'a str, executable: &str) -> Option<&'a str> {
    // 部分调用方没有给含空格的程序路径加引号；只在完整路径匹配时补救。
    if !command_line.starts_with('"') && executable.contains([' ', '\t']) {
        if let Some(prefix) = command_line.get(..executable.len()) {
            let remaining = &command_line[executable.len()..];
            if (remaining.is_empty() || remaining.starts_with([' ', '\t']))
                && prefix
                    .replace('/', "\\")
                    .eq_ignore_ascii_case(&executable.replace('/', "\\"))
            {
                let parameters = remaining.trim_start_matches([' ', '\t']);
                return (!parameters.is_empty()).then_some(parameters);
            }
        }
    }

    // 按 Windows 的 argv[0] 规则切分，保留后续参数原有的引号和转义。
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

#[cfg(test)]
mod tests {
    use super::{command_line_parameters, restart_parameters, should_elevate_on_startup};

    const EXE: &str = r"C:\Program Files\MXU\mxu.exe";

    #[test]
    fn startup_never_relaunches_an_elevated_process() {
        assert!(!should_elevate_on_startup(true));
    }

    #[test]
    fn preserves_parameters_after_quoted_executable() {
        let parameters = r#"--autostart --instance "收菜 2" --quit-after-run "" "a\"b""#;
        let command_line = format!("\"{EXE}\"\t  {parameters}");
        assert_eq!(
            command_line_parameters(&command_line, EXE),
            Some(parameters)
        );
    }

    #[test]
    fn recovers_parameters_after_matching_unquoted_executable() {
        let parameters = r#"--autostart --instance "收菜 2" --quit-after-run"#;
        let command_line = format!("c:/program files/mxu/MXU.exe\t {parameters}");
        assert_eq!(
            command_line_parameters(&command_line, EXE),
            Some(parameters)
        );
        assert_eq!(command_line_parameters(EXE, EXE), None);
    }

    #[test]
    fn uses_argv_zero_for_an_unrelated_or_partial_path() {
        assert_eq!(
            command_line_parameters(r"launcher.exe --autostart", EXE),
            Some("--autostart")
        );
        assert_eq!(
            command_line_parameters(r"C:\Program Files\MXU\mxu.exe.backup --autostart", EXE),
            Some(r"Files\MXU\mxu.exe.backup --autostart")
        );
        assert_eq!(command_line_parameters(&format!("\"{EXE}\" \t"), EXE), None);
    }

    #[test]
    fn prepends_skip_flag_without_rewriting_original_arguments() {
        let command_line = format!("\"{EXE}\" --autostart --instance \"收菜 2\" -- raw");
        assert_eq!(
            restart_parameters(&command_line, EXE, true).as_deref(),
            Some(r#"--skip-startup-tasks --autostart --instance "收菜 2" -- raw"#)
        );
        assert_eq!(
            restart_parameters(EXE, EXE, true).as_deref(),
            Some("--skip-startup-tasks")
        );
        assert_eq!(restart_parameters(EXE, EXE, false), None);
    }
}
