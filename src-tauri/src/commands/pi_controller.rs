use std::sync::Arc;

use maa_framework::{
    controller::{Controller, HarmonyOSControllerBuilder},
    toolkit::{BrowserPage, Toolkit},
    BrowserConnection, BrowserInputMethod,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{maa_core::require_controller_version, AppConfigState};

pub(super) fn declaration(
    project: &AppConfigState,
    name: &str,
    kind: &str,
) -> Result<Value, String> {
    let interface = project
        .project_interface
        .lock()
        .map_err(|e| e.to_string())?;
    interface
        .as_ref()
        .and_then(|pi| pi["controller"].as_array())
        .and_then(|controllers| {
            controllers
                .iter()
                .find(|c| c["name"] == name && c["type"] == kind)
        })
        .cloned()
        .ok_or_else(|| "PI_CONTROLLER_NOT_DECLARED".into())
}

pub(super) fn check_deferred(project: &AppConfigState, name: &str) -> Result<(), String> {
    let win32 = &declaration(project, name, "Win32")?["win32"];
    if win32["deferred_binding"] != true
        || win32.get("class_regex").is_some()
        || win32.get("window_regex").is_some()
    {
        return Err("PI_CONTROLLER_METHOD_INVALID: win32.deferred_binding".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "connection", deny_unknown_fields)]
enum Browser {
    Attach {
        url_regex: Option<String>,
        title_regex: Option<String>,
        #[serde(default)]
        input: BrowserInputMethod,
    },
    Endpoint {
        endpoint: Option<String>,
        url_regex: Option<String>,
        title_regex: Option<String>,
        #[serde(default)]
        input: BrowserInputMethod,
    },
    Launch {
        url: String,
        #[serde(default)]
        headless: bool,
        width: Option<i32>,
        height: Option<i32>,
        #[serde(default)]
        input: BrowserInputMethod,
    },
}

impl Browser {
    fn read(project: &AppConfigState, name: &str) -> Result<Self, String> {
        let pi = declaration(project, name, "Browser")?;
        let mut options = pi
            .get("browser")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(obj) = options.as_object_mut() {
            obj.entry("connection").or_insert_with(|| "Attach".into());
        }
        serde_json::from_value(options).map_err(|_| "PI_CONTROLLER_METHOD_INVALID: browser".into())
    }

    fn connection(
        &self,
        local_endpoint: Option<&str>,
        executable: Option<String>,
        user_data_dir: Option<String>,
    ) -> Result<(BrowserConnection, BrowserInputMethod), String> {
        Ok(match self {
            Self::Attach { input, .. } => (BrowserConnection::Attach { user_data_dir }, *input),
            Self::Endpoint {
                endpoint, input, ..
            } => {
                let endpoint = endpoint
                    .as_deref()
                    .or(local_endpoint)
                    .filter(|v| !v.is_empty())
                    .ok_or("BROWSER_ENDPOINT_REQUIRED")?;
                if !Regex::new(r"^(http://[^/@?#\s]+(/(json/version)?)?|ws://[^/@?#\s]+/devtools/browser(/[^#\s]+)?)$").unwrap().is_match(endpoint) {
                    return Err("PI_CONTROLLER_METHOD_INVALID: browser.endpoint".into());
                }
                (
                    BrowserConnection::Endpoint {
                        endpoint: endpoint.to_owned(),
                    },
                    *input,
                )
            }
            Self::Launch {
                url,
                headless,
                width,
                height,
                input,
            } => {
                if !Regex::new(r"^https?://[^/\s]+").unwrap().is_match(url) {
                    return Err("PI_CONTROLLER_METHOD_INVALID: browser.url".into());
                }
                if width.is_some() != height.is_some()
                    || [width, height]
                        .into_iter()
                        .flatten()
                        .any(|v| !(1..=16384).contains(v))
                {
                    return Err("PI_CONTROLLER_METHOD_INVALID: browser.width/height".into());
                }
                (
                    BrowserConnection::Launch {
                        url: url.clone(),
                        headless: *headless,
                        width: *width,
                        height: *height,
                        executable,
                        user_data_dir,
                    },
                    *input,
                )
            }
        })
    }

    fn pages(&self, connection: &BrowserConnection) -> Result<Vec<BrowserPage>, String> {
        let (url_regex, title_regex) = match self {
            Self::Attach {
                url_regex,
                title_regex,
                ..
            }
            | Self::Endpoint {
                url_regex,
                title_regex,
                ..
            } => (url_regex, title_regex),
            Self::Launch { .. } => {
                return Err("PI_CONTROLLER_METHOD_INVALID: browser.connection".into())
            }
        };
        let filter = |s: &Option<String>| {
            s.as_deref()
                .map(Regex::new)
                .transpose()
                .map_err(|_| "PI_CONTROLLER_METHOD_INVALID: browser.regex")
        };
        let url = filter(url_regex)?;
        let title = filter(title_regex)?;
        let mut pages = Toolkit::find_browser_pages(connection).map_err(|e| e.to_string())?;
        pages.retain(|p| {
            url.as_ref().is_none_or(|r| r.is_match(&p.url))
                && title.as_ref().is_none_or(|r| r.is_match(&p.title))
        });
        Ok(pages)
    }
}

pub(super) fn browser(
    project: &AppConfigState,
    name: &str,
    target_id: &str,
    endpoint: Option<&str>,
    executable: Option<String>,
    user_data_dir: Option<String>,
) -> Result<Controller, String> {
    let browser = Browser::read(project, name)?;
    let (connection, input) = browser.connection(endpoint, executable, user_data_dir)?;
    if !matches!(connection, BrowserConnection::Launch { .. })
        && !browser
            .pages(&connection)?
            .iter()
            .any(|p| p.target_id == target_id)
    {
        return Err("BROWSER_PAGE_NOT_FOUND".into());
    }
    Controller::new_browser(target_id, &connection, input).map_err(|e| e.to_string())
}

pub(super) fn harmonyos(
    project: &AppConfigState,
    name: &str,
    path: &str,
    serial: &str,
) -> Result<Controller, String> {
    declaration(project, name, "HarmonyOS")?;
    // Only run an HDC executable found on this host.
    let devices = Toolkit::find_harmonyos_devices(None).map_err(|e| e.to_string())?;
    let device = devices
        .iter()
        .find(|d| {
            !serial.is_empty() && !path.is_empty() && d.hdc_path == path && d.hdc_serial == serial
        })
        .ok_or("HARMONYOS_DEVICE_NOT_FOUND")?;
    HarmonyOSControllerBuilder::new(&device.hdc_path)
        .serial(&device.hdc_serial)
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Target {
    Device {
        name: String,
        hdc_path: String,
        hdc_serial: String,
    },
    Page(BrowserPage),
}

pub async fn find_targets(
    project: Arc<AppConfigState>,
    name: String,
    kind: String,
    endpoint: Option<String>,
    user_data_dir: Option<String>,
) -> Result<Vec<Target>, String> {
    tokio::task::spawn_blocking(move || {
        require_controller_version(semver::Version::parse("6.1.0-rc.1").unwrap())?;
        match kind.as_str() {
            "HarmonyOS" => {
                declaration(&project, &name, &kind)?;
                Ok(Toolkit::find_harmonyos_devices(None)
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .filter(|d| !d.hdc_path.is_empty() && !d.hdc_serial.is_empty())
                    .map(|d| Target::Device {
                        name: d.name,
                        hdc_path: d.hdc_path,
                        hdc_serial: d.hdc_serial,
                    })
                    .collect())
            }
            "Browser" => {
                let browser = Browser::read(&project, &name)?;
                let (connection, _) =
                    browser.connection(endpoint.as_deref(), None, user_data_dir)?;
                Ok(browser
                    .pages(&connection)?
                    .into_iter()
                    .map(Target::Page)
                    .collect())
            }
            _ => Err("PI_CONTROLLER_NOT_DECLARED".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn maa_find_controller_targets(
    app_config: tauri::State<'_, Arc<AppConfigState>>,
    name: String,
    kind: String,
    endpoint: Option<String>,
    user_data_dir: Option<String>,
) -> Result<Vec<Target>, String> {
    find_targets(
        app_config.inner().clone(),
        name,
        kind,
        endpoint,
        user_data_dir,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarations_control_deferred_binding_and_browser_connections() {
        let project = AppConfigState::default();
        *project.project_interface.lock().unwrap() = Some(serde_json::json!({"controller":[
            {"name":"later","type":"Win32","win32":{"deferred_binding":true}},
            {"name":"conflict","type":"Win32","win32":{"deferred_binding":true,"window_regex":""}},
            {"name":"endpoint","type":"Browser","browser":{"connection":"Endpoint","endpoint":"http://localhost:9222","input":"Touch"}},
            {"name":"bad","type":"Browser","browser":{"connection":"Launch","url":"https://example.org","width":512}},
            {"name":"attach","type":"Browser"}
        ]}));
        assert!(check_deferred(&project, "later").is_ok());
        assert_eq!(
            Browser::read(&project, "attach")
                .unwrap()
                .connection(None, None, Some("profile".into()))
                .unwrap()
                .0,
            BrowserConnection::Attach {
                user_data_dir: Some("profile".into())
            }
        );
        assert!(check_deferred(&project, "conflict").is_err());
        assert!(declaration(&project, "later", "Win32ChildSession").is_err());
        let browser = Browser::read(&project, "endpoint").unwrap();
        assert_eq!(
            browser
                .connection(Some("http://other"), None, None)
                .unwrap(),
            (
                BrowserConnection::Endpoint {
                    endpoint: "http://localhost:9222".into()
                },
                BrowserInputMethod::Touch
            )
        );
        assert!(Browser::read(&project, "bad")
            .unwrap()
            .connection(None, None, None)
            .is_err());
        assert!(matches!(
            Browser::read(&project, "attach").unwrap(),
            Browser::Attach {
                input: BrowserInputMethod::Mouse,
                ..
            }
        ));
    }
}
