use std::fs;
use std::path::Path;

use crate::models::AppSettings;
use crate::storage::atomic_write;
use crate::storage::keyring_store::{OsKeyringStore, SecretStore};

pub fn load_settings(config_dir: &Path) -> AppSettings {
    let store = OsKeyringStore::new();
    load_settings_with_store(config_dir, &store)
}

pub fn load_settings_with_store(config_dir: &Path, store: &dyn SecretStore) -> AppSettings {
    let path = config_dir.join("settings.json");
    let mut loaded: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();

    let legacy_key = loaded.gemini_api_key.trim().to_string();
    if !legacy_key.is_empty() {
        match store.set_secret(&legacy_key) {
            Ok(()) => {
                let mut scrubbed = loaded.clone();
                scrubbed.gemini_api_key = String::new();
                scrubbed.api_key_in_keyring = true;
                scrubbed.has_api_key = false;
                scrubbed.api_key_hint = None;
                if let Ok(json_bytes) = serde_json::to_vec_pretty(&scrubbed) {
                    let _ = atomic_write(&path, &json_bytes);
                }
                loaded.gemini_api_key = legacy_key.clone();
                loaded.api_key_in_keyring = true;
                loaded.has_api_key = true;
                loaded.api_key_hint = AppSettings::mask_api_key(&legacy_key);
            }
            Err(_) => {
                loaded.gemini_api_key = legacy_key.clone();
                loaded.api_key_in_keyring = false;
                loaded.has_api_key = true;
                loaded.api_key_hint = AppSettings::mask_api_key(&legacy_key);
            }
        }
        return loaded;
    }

    match store.get_secret() {
        Ok(Some(secret)) => {
            let trimmed = secret.trim().to_string();
            if !trimmed.is_empty() {
                loaded.has_api_key = true;
                loaded.api_key_hint = AppSettings::mask_api_key(&trimmed);
                loaded.gemini_api_key = trimmed;
                loaded.api_key_in_keyring = true;
            } else {
                loaded.gemini_api_key = String::new();
                loaded.api_key_in_keyring = false;
                loaded.has_api_key = false;
                loaded.api_key_hint = None;
            }
        }
        Ok(None) | Err(_) => {
            loaded.gemini_api_key = String::new();
            loaded.api_key_in_keyring = false;
            loaded.has_api_key = false;
            loaded.api_key_hint = None;
        }
    }

    loaded
}

pub fn save_settings(config_dir: &Path, settings: &AppSettings) -> Result<AppSettings, String> {
    let store = OsKeyringStore::new();
    save_settings_with_store(config_dir, settings, &store)
}

pub fn save_settings_with_store(
    config_dir: &Path,
    settings: &AppSettings,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let incoming_key = settings.gemini_api_key.trim().to_string();
    let existing = load_settings_with_store(config_dir, store);
    let effective_key = if incoming_key.is_empty() {
        existing.gemini_api_key.trim().to_string()
    } else {
        incoming_key
    };

    let mut disk_settings = settings.clone();
    disk_settings.has_api_key = false;
    disk_settings.api_key_hint = None;

    let mut returned_settings = settings.clone();
    returned_settings.gemini_api_key = effective_key.clone();
    returned_settings.has_api_key = !effective_key.is_empty();
    returned_settings.api_key_hint = AppSettings::mask_api_key(&effective_key);

    if !effective_key.is_empty() {
        match store.set_secret(&effective_key) {
            Ok(()) => {
                disk_settings.gemini_api_key = String::new();
                disk_settings.api_key_in_keyring = true;
                returned_settings.api_key_in_keyring = true;
            }
            Err(_) => {
                disk_settings.gemini_api_key = effective_key;
                disk_settings.api_key_in_keyring = false;
                returned_settings.api_key_in_keyring = false;
            }
        }
    } else {
        disk_settings.gemini_api_key = String::new();
        disk_settings.api_key_in_keyring = false;
        returned_settings.api_key_in_keyring = false;
    }

    let json_bytes = serde_json::to_vec_pretty(&disk_settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    let path = config_dir.join("settings.json");
    atomic_write(&path, &json_bytes)?;

    Ok(returned_settings)
}

pub fn set_gemini_api_key(config_dir: &Path, api_key: &str) -> Result<AppSettings, String> {
    let store = OsKeyringStore::new();
    set_gemini_api_key_with_store(config_dir, api_key, &store)
}

pub fn set_gemini_api_key_with_store(
    config_dir: &Path,
    api_key: &str,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("API anahtarı boş olamaz.".to_string());
    }
    let mut current = load_settings_with_store(config_dir, store);
    current.gemini_api_key = trimmed.to_string();
    save_settings_with_store(config_dir, &current, store)
}

pub fn clear_gemini_api_key(config_dir: &Path) -> Result<AppSettings, String> {
    let store = OsKeyringStore::new();
    clear_gemini_api_key_with_store(config_dir, &store)
}

pub fn clear_gemini_api_key_with_store(
    config_dir: &Path,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let mut current = load_settings_with_store(config_dir, store);
    let _ = store.delete_secret();
    current.gemini_api_key = String::new();
    current.api_key_in_keyring = false;
    current.has_api_key = false;
    current.api_key_hint = None;

    let json_bytes = serde_json::to_vec_pretty(&current)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    let path = config_dir.join("settings.json");
    atomic_write(&path, &json_bytes)?;

    Ok(current)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use tempfile::tempdir;

    struct MockSecretStore {
        secret: Mutex<Option<String>>,
        fail_read: bool,
        fail_write: bool,
        fail_delete: bool,
    }

    impl MockSecretStore {
        fn new() -> Self {
            Self {
                secret: Mutex::new(None),
                fail_read: false,
                fail_write: false,
                fail_delete: false,
            }
        }

        fn failing(fail_read: bool, fail_write: bool, fail_delete: bool) -> Self {
            Self {
                secret: Mutex::new(None),
                fail_read,
                fail_write,
                fail_delete,
            }
        }

        fn current(&self) -> Option<String> {
            self.secret.lock().unwrap().clone()
        }
    }

    impl SecretStore for MockSecretStore {
        fn get_secret(&self) -> Result<Option<String>, String> {
            if self.fail_read {
                return Err("mock keyring read error".to_string());
            }
            Ok(self.secret.lock().unwrap().clone())
        }

        fn set_secret(&self, secret: &str) -> Result<(), String> {
            if self.fail_write {
                return Err("mock keyring write error".to_string());
            }
            *self.secret.lock().unwrap() = Some(secret.to_string());
            Ok(())
        }

        fn delete_secret(&self) -> Result<(), String> {
            if self.fail_delete {
                return Err("mock keyring delete error".to_string());
            }
            *self.secret.lock().unwrap() = None;
            Ok(())
        }
    }

    #[test]
    fn load_settings_falls_back_on_missing_or_corrupt() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        let default_loaded = load_settings_with_store(&config_dir, &store);
        let expected = AppSettings::default();
        assert_eq!(default_loaded.default_gemini_voice, expected.default_gemini_voice);
        assert_eq!(default_loaded.default_original_gain, expected.default_original_gain);
        assert!(!default_loaded.api_key_in_keyring);

        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("settings.json"), b"{not valid json").unwrap();
        let corrupt_loaded = load_settings_with_store(&config_dir, &store);
        assert_eq!(corrupt_loaded.default_edge_voice_tr, expected.default_edge_voice_tr);
        assert!(!corrupt_loaded.api_key_in_keyring);
    }

    #[test]
    fn save_and_reload_settings_roundtrip_keeps_disk_free_of_api_key() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        let mut custom = AppSettings::default();
        custom.gemini_api_key = "test-key-123".to_string();
        custom.preferred_mic_id = "mic-usb-01".to_string();
        custom.default_original_gain = 0.25;
        custom.default_translation_gain = 0.90;
        custom.noise_suppression = true;
        custom.output_dir = Some("D:/KabinArchive".to_string());

        let saved = save_settings_with_store(&config_dir, &custom, &store).unwrap();
        assert_eq!(saved.gemini_api_key, "test-key-123");
        assert!(saved.api_key_in_keyring);
        assert_eq!(store.current().as_deref(), Some("test-key-123"));

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        assert!(!disk_raw.contains("test-key-123"));
        let disk_parsed: AppSettings = serde_json::from_str(&disk_raw).unwrap();
        assert!(disk_parsed.gemini_api_key.is_empty());

        let reloaded = load_settings_with_store(&config_dir, &store);
        assert_eq!(reloaded.gemini_api_key, "test-key-123");
        assert!(reloaded.api_key_in_keyring);
        assert_eq!(reloaded.preferred_mic_id, "mic-usb-01");
        assert_eq!(reloaded.default_original_gain, 0.25);
        assert_eq!(reloaded.default_translation_gain, 0.90);
        assert!(reloaded.noise_suppression);
        assert_eq!(reloaded.output_dir.as_deref(), Some("D:/KabinArchive"));
        assert!(!reloaded.onboarding_completed);
    }

    #[test]
    fn load_settings_migrates_legacy_plaintext_key_and_scrubs_disk_json() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();
        let store = MockSecretStore::new();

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
        assert!(!parsed.api_key_in_keyring);
        assert_eq!(parsed.gemini_api_key, "legacy-key-456");

        fs::write(config_dir.join("settings.json"), legacy_json).unwrap();
        let loaded = load_settings_with_store(&config_dir, &store);
        assert!(!loaded.onboarding_completed);
        assert!(loaded.hide_text_during_practice);
        assert!(loaded.api_key_in_keyring);
        assert_eq!(loaded.gemini_api_key, "legacy-key-456");
        assert_eq!(loaded.preferred_mic_id, "mic-legacy");
        assert!(loaded.noise_suppression);
        assert_eq!(loaded.output_dir.as_deref(), Some("D:/OldKabin"));
        assert_eq!(store.current().as_deref(), Some("legacy-key-456"));

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        assert!(!disk_raw.contains("legacy-key-456"));
        let disk_parsed: AppSettings = serde_json::from_str(&disk_raw).unwrap();
        assert!(disk_parsed.gemini_api_key.is_empty());
    }

    #[test]
    fn saving_empty_api_key_preserves_existing_secret_and_clear_deletes_it() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        let saved =
            set_gemini_api_key_with_store(&config_dir, "AIzaSySecretToKeep7xQ2", &store).unwrap();
        assert!(saved.api_key_in_keyring);
        assert!(saved.has_api_key);
        assert_eq!(saved.api_key_hint.as_deref(), Some("AIza••••7xQ2"));
        assert_eq!(store.current().as_deref(), Some("AIzaSySecretToKeep7xQ2"));

        let mut updated = saved.redacted_for_ui();
        updated.preferred_mic_id = "mic-new".to_string();
        assert!(updated.gemini_api_key.is_empty());

        let preserved = save_settings_with_store(&config_dir, &updated, &store).unwrap();
        assert_eq!(preserved.gemini_api_key, "AIzaSySecretToKeep7xQ2");
        assert!(preserved.api_key_in_keyring);
        assert!(preserved.has_api_key);
        assert_eq!(preserved.preferred_mic_id, "mic-new");
        assert_eq!(store.current().as_deref(), Some("AIzaSySecretToKeep7xQ2"));

        let empty_set = set_gemini_api_key_with_store(&config_dir, "   ", &store);
        assert!(empty_set.is_err());

        let cleared = clear_gemini_api_key_with_store(&config_dir, &store).unwrap();
        assert!(cleared.gemini_api_key.is_empty());
        assert!(!cleared.api_key_in_keyring);
        assert!(!cleared.has_api_key);
        assert_eq!(cleared.api_key_hint, None);
        assert_eq!(store.current(), None);

        let reloaded = load_settings_with_store(&config_dir, &store);
        assert!(reloaded.gemini_api_key.is_empty());
        assert!(!reloaded.api_key_in_keyring);
        assert!(!reloaded.has_api_key);
        assert_eq!(reloaded.api_key_hint, None);
    }

    #[test]
    fn store_failures_fall_back_gracefully() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let failing_write_store = MockSecretStore::failing(false, true, false);

        let mut custom = AppSettings::default();
        custom.gemini_api_key = "fallback-key-789".to_string();
        let saved = save_settings_with_store(&config_dir, &custom, &failing_write_store).unwrap();
        assert_eq!(saved.gemini_api_key, "fallback-key-789");
        assert!(!saved.api_key_in_keyring);

        let migrated_fail = load_settings_with_store(&config_dir, &failing_write_store);
        assert_eq!(migrated_fail.gemini_api_key, "fallback-key-789");
        assert!(!migrated_fail.api_key_in_keyring);

        let failing_read_store = MockSecretStore::failing(true, false, false);
        let empty_dir = dir.path().join("empty_config");
        let loaded = load_settings_with_store(&empty_dir, &failing_read_store);
        assert!(loaded.gemini_api_key.is_empty());
        assert!(!loaded.api_key_in_keyring);
    }

    #[test]
    fn hide_text_during_practice_defaults_true_and_persists_false() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        let defaults = load_settings_with_store(&config_dir, &store);
        assert!(defaults.hide_text_during_practice);

        let mut custom = defaults;
        custom.hide_text_during_practice = false;
        save_settings_with_store(&config_dir, &custom, &store).unwrap();

        let reloaded = load_settings_with_store(&config_dir, &store);
        assert!(!reloaded.hide_text_during_practice);
    }
}
