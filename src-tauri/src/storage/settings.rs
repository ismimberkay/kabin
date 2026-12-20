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
        assert!(!reloaded.onboarding_completed);
    }

    #[test]
    fn load_settings_deserializes_legacy_json_without_onboarding_completed() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();

        let legacy_json = r#"{
  "geminiApiKey": "legacy-key-456",
  "defaultGeminiModel": "gemini-3.8-flash-lite-tts",
  "defaultGeminiVoice": "Kore",
  "defaultEdgeVoiceEn": "en-US-AndrewMultilingualNeural",
  "defaultEdgeVoiceTr": "tr-TR-AhmetNeural",
  "preferredMicId": "mic-legacy",
  "defaultOriginalGain": 0.35,
  "defaultTranslationGain": 0.85,
  "echoCancellation": false,
  "autoGainControl": false,
  "noiseSuppression": true,
  "outputDir": "D:/OldKabin"
}"#;

        let parsed: AppSettings = serde_json::from_str(legacy_json).unwrap();
        assert!(!parsed.onboarding_completed);
        assert_eq!(parsed.gemini_api_key, "legacy-key-456");

        fs::write(config_dir.join("settings.json"), legacy_json).unwrap();
        let loaded = load_settings(&config_dir);
        assert!(!loaded.onboarding_completed);
        assert!(loaded.hide_text_during_practice);
        assert_eq!(loaded.gemini_api_key, "legacy-key-456");
        assert_eq!(loaded.preferred_mic_id, "mic-legacy");
        assert!(loaded.noise_suppression);
        assert_eq!(loaded.output_dir.as_deref(), Some("D:/OldKabin"));
    }

    #[test]
    fn hide_text_during_practice_defaults_true_and_persists_false() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");

        let defaults = load_settings(&config_dir);
        assert!(defaults.hide_text_during_practice);

        let mut custom = defaults;
        custom.hide_text_during_practice = false;
        save_settings(&config_dir, &custom).unwrap();

        let reloaded = load_settings(&config_dir);
        assert!(!reloaded.hide_text_during_practice);
    }
}
