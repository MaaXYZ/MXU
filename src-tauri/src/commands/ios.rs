use maa_framework::{
    common::{IosConnectionMethod, IosScreencapMethod},
    controller::Controller,
    toolkit::Toolkit,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub enum Transport {
    #[default]
    Auto,
    #[serde(rename = "USB")]
    Usb,
    #[serde(rename = "WiFi")]
    Wifi,
}

impl From<Transport> for IosConnectionMethod {
    fn from(transport: Transport) -> Self {
        match transport {
            Transport::Auto => Self::Auto,
            Transport::Usb => Self::Usb,
            Transport::Wifi => Self::Wifi,
        }
    }
}

fn capture_methods(value: Option<&str>) -> Result<IosScreencapMethod, String> {
    let Some(value) = value else {
        return Ok(IosScreencapMethod::DEFAULT);
    };
    let mut methods = IosScreencapMethod::empty();
    for item in value.split(['|', ',']).map(str::trim) {
        methods |= match item {
            "Stream" => IosScreencapMethod::STREAM,
            "ScreenshotService" => IosScreencapMethod::SCREENSHOT_SERVICE,
            _ => return Err(format!("IOS_CAPTURE_METHOD_INVALID: {item}")),
        };
    }
    Ok(methods)
}

pub fn create(
    udid: &str,
    connection: Transport,
    screencap: Option<&str>,
    config: &serde_json::Map<String, serde_json::Value>,
) -> Result<Controller, String> {
    super::maa_core::require_controller_version(semver::Version::new(5, 16, 0))?;
    Controller::new_ios(udid, capture_methods(screencap)?, connection.into(), config)
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct DiscoveryOptions {
    #[serde(default)]
    connection: Transport,
    server_port: Option<u16>,
}

#[derive(Serialize)]
pub struct Device {
    udid: String,
    name: String,
}

#[tauri::command]
pub async fn maa_find_ios_devices(options: DiscoveryOptions) -> Result<Vec<Device>, String> {
    tokio::task::spawn_blocking(move || {
        super::maa_core::require_controller_version(semver::Version::new(5, 16, 0))?;
        let toolkit = maa_framework::sys::loaded_library().ok_or("MAAFW_NOT_INITIALIZED")?;
        if toolkit.MaaToolkitIOSDeviceFindWithOptions.is_err() {
            return Err("IOS_TOOLKIT_REQUIRED".to_owned());
        }
        let mut config = serde_json::json!({});
        if let Some(port) = options.server_port {
            config["server_port"] = port.into();
        }
        Toolkit::find_ios_devices_with_options(options.connection.into(), &config, None)
            .map(|devices| {
                devices
                    .into_iter()
                    .map(|d| Device {
                        udid: d.udid,
                        name: d.name,
                    })
                    .collect()
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimal_connection_uses_auto_transport_and_empty_options() {
        let request = serde_json::json!({"type":"IOS", "udid":"test"});
        let config: super::super::types::ControllerConfig =
            serde_json::from_value(request).unwrap();
        let super::super::types::ControllerConfig::Ios {
            connection,
            config,
            screencap,
            ..
        } = config
        else {
            panic!("expected iOS controller");
        };
        assert_eq!(connection, Transport::Auto);
        assert!(config.is_empty());
        assert!(screencap.is_none());
    }

    #[test]
    fn parses_pi_capture_methods() {
        for value in ["Stream|ScreenshotService", "ScreenshotService, Stream"] {
            assert_eq!(
                capture_methods(Some(value)).unwrap(),
                IosScreencapMethod::STREAM | IosScreencapMethod::SCREENSHOT_SERVICE
            );
        }
        assert_eq!(capture_methods(None).unwrap(), IosScreencapMethod::DEFAULT);
        assert!(capture_methods(Some("invalid")).is_err());
    }
}
