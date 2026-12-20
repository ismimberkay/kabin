use std::fs;
use std::path::Path;

use crate::models::AppSettings;
use crate::storage::atomic_write;

pub fn load_settings(config_dir: &Path) -> AppSettings {
    let path = config_dir.join("settings.json");
    let Ok(content) = fs::read_to_string(&path) else {
        return AppSettings::default();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

pub fn save_settings(config_dir: &Path, settings: &AppSettings) -> Result<AppSettings, String> {
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let json_bytes = serde_json::to_vec_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    let path = config_dir.join("settings.json");
    atomic_write(&path, &json_bytes)?;

    Ok(settings.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn load_settings_falls_back_on_missing_or_corrupt() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        let default_loaded = load_settings(&config_dir);
        let expected = AppSettings::default();
        assert_eq!(default_loaded.default_gemini_voice, expected.default_gemini_voice);
        assert_eq!(default_loaded.default_original_gain, expected.default_original_gain);

        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("settings.json"), b"{not valid json").unwrap();
        let corrupt_loaded = load_settings(&config_dir);
        assert_eq!(corrupt_loaded.default_edge_voice_tr, expected.default_edge_voice_tr);
    }

    #[test]
    fn save_and_reload_settings_roundtrip() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        let mut custom = AppSettings::default();
        custom.gemini_api_key = "test-key-123".to_string();
        custom.preferred_mic_id = "mic-usb-01".to_string();
        custom.default_original_gain = 0.25;
        custom.default_translation_gain = 0.90;
        custom.noise_suppression = true;
        custom.output_dir = Some("D:/KabinArchive".to_string());

        let saved = save_settings(&config_dir, &custom).unwrap();
        assert_eq!(saved.gemini_api_key, "test-key-123");

        let reloaded = load_settings(&config_dir);
        assert_eq!(reloaded.gemini_api_key, "test-key-123");
        assert_eq!(reloaded.preferred_mic_id, "mic-usb-01");
        assert_eq!(reloaded.default_original_gain, 0.25);
        assert_eq!(reloaded.default_translation_gain, 0.90);
        assert!(reloaded.noise_suppression);
        assert_eq!(reloaded.output_dir.as_deref(), Some("D:/KabinArchive"));
    }
}
