use std::path::Path;

use serde_json::{Map, Value};

use super::AppConfigState;

#[derive(serde::Deserialize)]
struct CustomDeclaration {
    library: String,
    #[serde(default)]
    config: Map<String, Value>,
}

pub(super) fn resolve(
    project: &AppConfigState,
    name: &str,
) -> Result<(String, Map<String, Value>), String> {
    let (declaration, base) = {
        let interface = project
            .project_interface
            .lock()
            .map_err(|e| e.to_string())?;
        let declaration = interface
            .as_ref()
            .and_then(|pi| pi["controller"].as_array())
            .and_then(|controllers| {
                controllers
                    .iter()
                    .find(|c| c["type"] == "Custom" && c["name"] == name)
            })
            .ok_or("CUSTOM_CONTROLLER_NOT_DECLARED")?["custom"]
            .clone();
        let base = project.base_path.lock().map_err(|e| e.to_string())?.clone();
        (declaration, base)
    };
    let custom: CustomDeclaration =
        serde_json::from_value(declaration).map_err(|_| "CUSTOM_CONTROLLER_CONFIG_INVALID")?;
    let root = Path::new(&base)
        .canonicalize()
        .map_err(|_| "CUSTOM_CONTROLLER_LIBRARY_INVALID")?;
    let relative = Path::new(&custom.library);
    if relative.is_absolute() {
        return Err("CUSTOM_CONTROLLER_LIBRARY_INVALID".into());
    }
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|_| "CUSTOM_CONTROLLER_LIBRARY_INVALID")?;
    if !path.starts_with(root) || !path.is_file() {
        return Err("CUSTOM_CONTROLLER_LIBRARY_INVALID".into());
    }
    let path = path
        .into_os_string()
        .into_string()
        .map_err(|_| "CUSTOM_CONTROLLER_LIBRARY_INVALID")?;
    Ok((path, custom.config))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_only_bundled_libraries_declared_by_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("controller"), []).unwrap();
        std::fs::write(dir.path().join("outside"), []).unwrap();
        let state = AppConfigState::default();
        *state.base_path.lock().unwrap() = root.to_str().unwrap().to_owned();
        *state.project_interface.lock().unwrap() = Some(serde_json::json!({"controller": [
            {"type":"Custom","name":"device","custom":{"library":"controller","config":{"id":"设备"}}},
            {"type":"Custom","name":"defaults","custom":{"library":"controller"}},
            {"type":"Custom","name":"escaped","custom":{"library":"../outside"}},
            {"type":"Custom","name":"invalid","custom":{"library":"controller","config":[]}}
        ]}));
        let (library, config) = resolve(&state, "device").unwrap();
        assert_eq!(
            Path::new(&library),
            root.join("controller").canonicalize().unwrap()
        );
        assert_eq!(config["id"], "设备");
        assert!(resolve(&state, "defaults").unwrap().1.is_empty());
        for name in ["escaped", "invalid", "missing"] {
            assert!(resolve(&state, name).is_err());
        }
    }

    #[tokio::test]
    #[ignore = "requires MXU_TEST_MAA_LIBRARY and MaaFramework's controller_plugin.cpp built as MXU_TEST_CONTROLLER_PLUGIN"]
    async fn connects_bundled_controller_using_the_installed_manifest() {
        use super::super::maa_core::connect_controller_impl;
        use super::super::types::{ControllerConfig, MaaState};
        use std::sync::Arc;

        let runtime = std::env::var_os("MXU_TEST_MAA_LIBRARY").unwrap();
        let plugin = std::env::var_os("MXU_TEST_CONTROLLER_PLUGIN").unwrap();
        maa_framework::load_library(Path::new(&runtime)).unwrap();
        let project_dir = tempfile::tempdir().unwrap();
        let filename = Path::new(&plugin).file_name().unwrap();
        std::fs::copy(&plugin, project_dir.path().join(filename)).unwrap();
        let pi = serde_json::json!({"controller": [{
            "name": "Demo", "type": "Custom",
            "custom": {"library": filename.to_str().unwrap(), "config": {"device": "demo"}}
        }]});
        std::fs::write(project_dir.path().join("interface.json"), pi.to_string()).unwrap();
        let project = Arc::new(AppConfigState::default());
        project.load_interface(project_dir.path());
        let state = Arc::new(MaaState::default());
        state
            .instances
            .lock()
            .unwrap()
            .entry("test".into())
            .or_default();
        let config: ControllerConfig = serde_json::from_value(
            serde_json::json!({"type": "Custom", "name": "Demo", "display_raw": true}),
        )
        .unwrap();
        let connection = connect_controller_impl(
            Arc::clone(&state),
            project,
            "test".into(),
            config,
            Arc::new(|_, _| {}),
        )
        .await
        .unwrap();
        let controller = state.instances.lock().unwrap()["test"]
            .controller
            .clone()
            .unwrap();
        assert!(controller.wait(connection).succeeded());
        let uuid: Value = serde_json::from_str(&controller.uuid().unwrap()).unwrap();
        assert_eq!(uuid, pi["controller"][0]["custom"]["config"]);
        assert!(controller
            .wait(controller.post_screencap().unwrap())
            .succeeded());
        assert_eq!(controller.cached_image().unwrap().width(), 2);
    }
}
