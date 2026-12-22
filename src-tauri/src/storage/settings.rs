use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::{Mutex, OnceLock};

use crate::models::{
    AppSettings, DEFAULT_THEME, DEFAULT_UI_LANGUAGE, DEFAULT_UI_MODE, VALID_THEMES,
    VALID_UI_LANGUAGES, VALID_UI_MODES,
};
use crate::storage::keyring_store::{OsKeyringStore, SecretStore};
use crate::storage::{
    atomic_write, atomic_write_with_mode, reject_unc_and_device_paths,
    reject_unc_or_device_canonical, strip_windows_verbatim_prefix,
};

pub const MAX_GEMINI_API_KEY_BYTES: usize = 512;
const MAX_SETTING_STRING_BYTES: usize = 512;

fn settings_lock() -> &'static Mutex<()> {
    static SETTINGS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    SETTINGS_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn validate_gemini_api_key(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("API anahtarı boş olamaz.".to_string());
    }
    if trimmed.len() > MAX_GEMINI_API_KEY_BYTES {
        return Err(format!(
            "API anahtarı çok uzun (en fazla {MAX_GEMINI_API_KEY_BYTES} karakter olabilir)."
        ));
    }
    if !trimmed.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(
            "API anahtarı geçersiz karakter içeriyor (boşluk, satır sonu veya görünmeyen karakter kullanılamaz)."
                .to_string(),
        );
    }
    Ok(trimmed)
}

fn normalize_theme_and_ui_mode(settings: &mut AppSettings) {
    if !VALID_THEMES.contains(&settings.theme.as_str()) {
        settings.theme = DEFAULT_THEME.to_string();
    }
    if !VALID_UI_MODES.contains(&settings.ui_mode.as_str()) {
        settings.ui_mode = DEFAULT_UI_MODE.to_string();
    }
    if !VALID_UI_LANGUAGES.contains(&settings.ui_language.as_str()) {
        settings.ui_language = DEFAULT_UI_LANGUAGE.to_string();
    }
    let trimmed_edge_en = settings.default_edge_voice_en.trim();
    if trimmed_edge_en.is_empty() || crate::tts::edge::is_deprecated_edge_voice(trimmed_edge_en) {
        settings.default_edge_voice_en = crate::tts::edge::DEFAULT_EDGE_VOICE_EN.to_string();
    }
}

fn validate_app_settings_bounds(settings: &AppSettings) -> Result<(), String> {
    if !settings.default_original_gain.is_finite()
        || !(0.0..=2.0).contains(&settings.default_original_gain)
    {
        return Err(
            "Geçersiz varsayılan orijinal ses seviyesi (0.0 ile 2.0 arasında sonlu bir sayı olmalıdır)."
                .to_string(),
        );
    }
    if !settings.default_translation_gain.is_finite()
        || !(0.0..=2.0).contains(&settings.default_translation_gain)
    {
        return Err(
            "Geçersiz varsayılan çeviri ses seviyesi (0.0 ile 2.0 arasında sonlu bir sayı olmalıdır)."
                .to_string(),
        );
    }
    if !VALID_THEMES.contains(&settings.theme.as_str()) {
        return Err(format!("Geçersiz tema ayarı: '{}'.", settings.theme));
    }
    if !VALID_UI_MODES.contains(&settings.ui_mode.as_str()) {
        return Err(format!(
            "Geçersiz arayüz modu ayarı: '{}'.",
            settings.ui_mode
        ));
    }
    if !VALID_UI_LANGUAGES.contains(&settings.ui_language.as_str()) {
        return Err(format!(
            "Geçersiz arayüz dili ayarı: '{}'.",
            settings.ui_language
        ));
    }
    for (label, value) in [
        ("preferredMicId", settings.preferred_mic_id.as_str()),
        ("defaultGeminiVoice", settings.default_gemini_voice.as_str()),
        ("defaultGeminiModel", settings.default_gemini_model.as_str()),
        (
            "defaultEdgeVoiceEn",
            settings.default_edge_voice_en.as_str(),
        ),
        (
            "defaultEdgeVoiceTr",
            settings.default_edge_voice_tr.as_str(),
        ),
    ] {
        if value.len() > MAX_SETTING_STRING_BYTES {
            return Err(format!(
                "Ayar alanı '{label}' çok uzun (en fazla {MAX_SETTING_STRING_BYTES} bayt olabilir)."
            ));
        }
    }
    Ok(())
}

fn parse_normalized_segments(path: &Path) -> Option<(bool, Vec<String>)> {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut has_windows_drive = false;
    let mut has_root = false;
    let mut segments: Vec<String> = Vec::new();

    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => {
                    has_windows_drive = true;
                }
                _ => return None,
            },
            Component::RootDir => {
                has_root = true;
            }
            Component::Normal(os_str) => {
                let seg = os_str.to_string_lossy().to_ascii_lowercase();
                let trimmed_seg = seg.trim_end_matches(['.', ' ']);
                if trimmed_seg.is_empty() {
                    return None;
                }
                segments.push(trimmed_seg.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir => return None,
        }
    }

    if !has_windows_drive && !has_root {
        let bytes = trimmed.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            has_windows_drive = true;
            let mut parsed = Vec::new();
            for s in trimmed[2..].split(['\\', '/']) {
                if s.is_empty() || s == "." {
                    continue;
                }
                if s == ".." {
                    return None;
                }
                let seg = s.to_ascii_lowercase();
                let trimmed_seg = seg.trim_end_matches(['.', ' ']);
                if trimmed_seg.is_empty() {
                    return None;
                }
                parsed.push(trimmed_seg.to_string());
            }
            segments = parsed;
        }
    }

    Some((has_windows_drive, segments))
}

fn is_allowed_temp_dot_segment(has_windows_drive: bool, segments: &[String], idx: usize) -> bool {
    if !segments[idx].starts_with(".tmp") {
        return false;
    }
    let raw_temp = std::env::temp_dir();
    let canonical_temp = raw_temp
        .canonicalize()
        .ok()
        .map(|p| strip_windows_verbatim_prefix(&p));

    let matches_prefix = |temp_path: &Path| -> bool {
        let Some((temp_drive, temp_segs)) = parse_normalized_segments(temp_path) else {
            return false;
        };
        temp_drive == has_windows_drive
            && idx == temp_segs.len()
            && segments[..idx] == temp_segs[..]
    };

    matches_prefix(&raw_temp)
        || canonical_temp
            .as_deref()
            .map(matches_prefix)
            .unwrap_or(false)
}

fn is_blocked_system_or_root_path(path: &Path) -> bool {
    let Some((has_windows_drive, segments)) = parse_normalized_segments(path) else {
        return true;
    };

    if segments.is_empty() {
        return true;
    }

    let mut saw_windows_autostart_parent = false;
    for (idx, seg) in segments.iter().enumerate() {
        if seg.starts_with('.') && !is_allowed_temp_dot_segment(has_windows_drive, &segments, idx) {
            return true;
        }
        if matches!(
            seg.as_str(),
            "launchagents" | "launchdaemons" | "start menu"
        ) {
            return true;
        }
        if seg == "startup" && saw_windows_autostart_parent {
            return true;
        }
        if matches!(seg.as_str(), "appdata" | "microsoft" | "windows") {
            saw_windows_autostart_parent = true;
        }
    }

    if has_windows_drive {
        if matches!(
            segments[0].as_str(),
            "windows" | "program files" | "program files (x86)" | "programdata"
        ) {
            return true;
        }
        if segments[0] == "users" && segments.len() <= 2 {
            return true;
        }
        return false;
    }

    let eff = if segments[0] == "private" {
        &segments[1..]
    } else {
        &segments[..]
    };

    if eff.is_empty() {
        return true;
    }

    if matches!(
        eff[0].as_str(),
        "etc"
            | "usr"
            | "bin"
            | "sbin"
            | "system"
            | "library"
            | "proc"
            | "sys"
            | "applications"
            | "opt"
            | "mnt"
            | "volumes"
            | "root"
            | "dev"
            | "boot"
    ) {
        return true;
    }

    if matches!(eff[0].as_str(), "users" | "home") && eff.len() <= 2 {
        return true;
    }

    if eff[0] == "var" {
        if eff.len() == 1 {
            return true;
        }
        return matches!(
            eff[1].as_str(),
            "log"
                | "db"
                | "run"
                | "root"
                | "lib"
                | "spool"
                | "cache"
                | "backups"
                | "mail"
                | "opt"
                | "local"
                | "vm"
                | "audit"
                | "protected"
        );
    }

    false
}

pub fn validate_output_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Çıktı klasörü boş olamaz.".to_string());
    }

    let path = PathBuf::from(trimmed);
    reject_unc_and_device_paths(&path)?;

    if is_blocked_system_or_root_path(&path) {
        return Err(format!(
            "Geçersiz çıktı klasörü (sistem veya kök dizini kullanılamaz): {trimmed}"
        ));
    }

    if !path.is_absolute() {
        return Err(format!(
            "Çıktı klasörü mutlak (tam) bir yol olmalıdır: {trimmed}"
        ));
    }

    let mut has_normal = false;
    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                return Err(format!(
                    "Çıktı klasörü '..' üst dizin geçişi içeremez: {trimmed}"
                ));
            }
            Component::Normal(_) => {
                has_normal = true;
            }
            _ => {}
        }
    }

    if !has_normal || path.parent().is_none() {
        return Err(format!(
            "Geçersiz çıktı klasörü (kök dizini kullanılamaz): {trimmed}"
        ));
    }

    let mut existing_ancestor: Option<&Path> = None;
    let mut missing_suffix: Vec<OsString> = Vec::new();
    let mut cursor: &Path = &path;

    loop {
        if fs::symlink_metadata(cursor).is_ok() {
            existing_ancestor = Some(cursor);
            break;
        }
        match (cursor.file_name(), cursor.parent()) {
            (Some(name), Some(parent)) => {
                missing_suffix.push(name.to_os_string());
                cursor = parent;
            }
            _ => break,
        }
    }

    if let Some(ancestor) = existing_ancestor {
        let canonical_ancestor = fs::canonicalize(ancestor)
            .map_err(|e| format!("Çıktı klasörü doğrulanamadı ({}): {e}", ancestor.display()))?;
        reject_unc_or_device_canonical(&canonical_ancestor)?;
        if !canonical_ancestor.is_dir() {
            return Err(format!(
                "Çıktı yolu bir klasör olmalıdır: {}",
                path.display()
            ));
        }
        let mut resolved = strip_windows_verbatim_prefix(&canonical_ancestor);
        for segment in missing_suffix.into_iter().rev() {
            resolved.push(segment);
        }
        if is_blocked_system_or_root_path(&resolved) {
            return Err(
                "Geçersiz çıktı klasörü (sistem veya kök dizini kullanılamaz).".to_string(),
            );
        }
        return Ok(resolved);
    }

    Ok(path)
}

pub fn load_settings_without_secret(config_dir: &Path) -> AppSettings {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = config_dir.join("settings.json");
    let mut loaded: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();
    normalize_theme_and_ui_mode(&mut loaded);
    loaded.gemini_api_key = String::new();
    loaded
}

pub fn load_settings(config_dir: &Path) -> AppSettings {
    let store = OsKeyringStore::new();
    load_settings_with_store(config_dir, &store)
}

fn load_settings_with_store_unlocked(config_dir: &Path, store: &dyn SecretStore) -> AppSettings {
    let path = config_dir.join("settings.json");
    let mut loaded: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();
    normalize_theme_and_ui_mode(&mut loaded);

    let legacy_key = loaded.gemini_api_key.trim().to_string();
    if !legacy_key.is_empty() {
        match store.set_secret(&legacy_key) {
            Ok(()) => {
                let mut scrubbed = loaded.clone();
                scrubbed.gemini_api_key = String::new();
                scrubbed.api_key_in_keyring = true;
                scrubbed.has_api_key = false;
                scrubbed.api_key_hint = None;
                scrubbed.keyring_warning = None;
                let scrub_warning = match serde_json::to_vec_pretty(&scrubbed) {
                    Ok(json_bytes) => match atomic_write(&path, &json_bytes) {
                        Ok(()) => None,
                        Err(err) => Some(format!(
                            "API key was migrated to OS keyring, but local settings file could not be scrubbed ({err})."
                        )),
                    },
                    Err(err) => Some(format!(
                        "API key was migrated to OS keyring, but scrubbed settings could not be serialized ({err})."
                    )),
                };
                loaded.gemini_api_key = legacy_key.clone();
                loaded.api_key_in_keyring = true;
                loaded.has_api_key = true;
                loaded.api_key_hint = AppSettings::mask_api_key(&legacy_key);
                loaded.keyring_warning = scrub_warning;
            }
            Err(err) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
                }
                loaded.gemini_api_key = legacy_key.clone();
                loaded.api_key_in_keyring = false;
                loaded.has_api_key = true;
                loaded.api_key_hint = AppSettings::mask_api_key(&legacy_key);
                loaded.keyring_warning = Some(format!(
                    "OS keyring unavailable ({err}); API key remains in local settings file."
                ));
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
                loaded.keyring_warning = None;
            } else {
                loaded.gemini_api_key = String::new();
                loaded.api_key_in_keyring = false;
                loaded.has_api_key = false;
                loaded.api_key_hint = None;
                loaded.keyring_warning = None;
            }
        }
        Ok(None) => {
            loaded.gemini_api_key = String::new();
            loaded.api_key_in_keyring = false;
            loaded.has_api_key = false;
            loaded.api_key_hint = None;
            loaded.keyring_warning = None;
        }
        Err(err) => {
            let had_keyring_key = loaded.api_key_in_keyring;
            loaded.gemini_api_key = String::new();
            loaded.has_api_key = false;
            loaded.api_key_hint = None;
            loaded.keyring_warning = if had_keyring_key {
                Some(format!(
                    "OS keyring unavailable ({err}); stored API key could not be read."
                ))
            } else {
                None
            };
        }
    }

    loaded
}

pub fn load_settings_with_store(config_dir: &Path, store: &dyn SecretStore) -> AppSettings {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_settings_with_store_unlocked(config_dir, store)
}

pub fn save_settings(config_dir: &Path, settings: &AppSettings) -> Result<AppSettings, String> {
    let store = OsKeyringStore::new();
    save_settings_with_store(config_dir, settings, &store)
}

fn save_settings_with_store_unlocked(
    config_dir: &Path,
    settings: &AppSettings,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    if let Some(ref custom_dir) = settings.output_dir {
        validate_output_dir(custom_dir)?;
    }
    validate_app_settings_bounds(settings)?;

    let incoming_key = settings.gemini_api_key.trim().to_string();
    if !incoming_key.is_empty() {
        validate_gemini_api_key(&incoming_key)?;
    }

    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let path = config_dir.join("settings.json");
    let existing_disk: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str::<AppSettings>(&content).ok())
        .unwrap_or_default();
    let disk_legacy_key = validate_gemini_api_key(&existing_disk.gemini_api_key)
        .map(ToOwned::to_owned)
        .unwrap_or_default();
    let disk_api_key_in_keyring = existing_disk.api_key_in_keyring;

    let keyring_snapshot = store.get_secret();
    let previous_secret: Result<Option<String>, ()> = match &keyring_snapshot {
        Ok(Some(secret)) => {
            let trimmed = secret.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        }
        Ok(None) => Ok(None),
        Err(_) => Err(()),
    };
    let had_keyring_key = disk_api_key_in_keyring || matches!(previous_secret, Ok(Some(_)));

    let mut disk_settings = settings.clone();
    disk_settings.has_api_key = false;
    disk_settings.api_key_hint = None;
    disk_settings.keyring_warning = None;

    let mut returned_settings = settings.clone();
    let mut restrict_file_mode = false;
    let mut keyring_updated = false;

    if incoming_key.is_empty() && disk_legacy_key.is_empty() {
        match keyring_snapshot {
            Ok(Some(secret)) => {
                let trimmed = secret.trim().to_string();
                if !trimmed.is_empty() {
                    disk_settings.gemini_api_key = String::new();
                    disk_settings.api_key_in_keyring = true;
                    returned_settings.gemini_api_key = trimmed.clone();
                    returned_settings.has_api_key = true;
                    returned_settings.api_key_hint = AppSettings::mask_api_key(&trimmed);
                    returned_settings.api_key_in_keyring = true;
                    returned_settings.keyring_warning = None;
                } else {
                    disk_settings.gemini_api_key = String::new();
                    disk_settings.api_key_in_keyring = false;
                    returned_settings.gemini_api_key = String::new();
                    returned_settings.has_api_key = false;
                    returned_settings.api_key_hint = None;
                    returned_settings.api_key_in_keyring = false;
                    returned_settings.keyring_warning = None;
                }
            }
            Ok(None) => {
                disk_settings.gemini_api_key = String::new();
                disk_settings.api_key_in_keyring = false;
                returned_settings.gemini_api_key = String::new();
                returned_settings.has_api_key = false;
                returned_settings.api_key_hint = None;
                returned_settings.api_key_in_keyring = false;
                returned_settings.keyring_warning = None;
            }
            Err(err) => {
                disk_settings.gemini_api_key = String::new();
                disk_settings.api_key_in_keyring = disk_api_key_in_keyring;
                returned_settings.gemini_api_key = String::new();
                returned_settings.has_api_key = false;
                returned_settings.api_key_hint = None;
                returned_settings.api_key_in_keyring = disk_api_key_in_keyring;
                returned_settings.keyring_warning = if disk_api_key_in_keyring {
                    Some(format!(
                        "OS keyring unavailable ({err}); stored API key could not be read."
                    ))
                } else {
                    None
                };
            }
        }
    } else {
        let effective_key = if incoming_key.is_empty() {
            disk_legacy_key
        } else {
            incoming_key
        };

        returned_settings.gemini_api_key = effective_key.clone();
        returned_settings.has_api_key = !effective_key.is_empty();
        returned_settings.api_key_hint = AppSettings::mask_api_key(&effective_key);

        match store.set_secret(&effective_key) {
            Ok(()) => {
                keyring_updated = true;
                disk_settings.gemini_api_key = String::new();
                disk_settings.api_key_in_keyring = true;
                returned_settings.api_key_in_keyring = true;
                returned_settings.keyring_warning = None;
            }
            Err(err) => {
                disk_settings.gemini_api_key = effective_key;
                disk_settings.api_key_in_keyring = had_keyring_key;
                returned_settings.api_key_in_keyring = false;
                returned_settings.keyring_warning = Some(format!(
                    "OS keyring unavailable ({err}); API key was saved to the local settings file."
                ));
                restrict_file_mode = true;
            }
        }
    }

    let write_result = (|| -> Result<(), String> {
        let json_bytes = serde_json::to_vec_pretty(&disk_settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        atomic_write_with_mode(&path, &json_bytes, restrict_file_mode)
    })();

    if let Err(err) = write_result {
        if keyring_updated {
            match previous_secret {
                Ok(Some(prev)) => {
                    let _ = store.set_secret(&prev);
                }
                Ok(None) => {
                    let _ = store.delete_secret();
                }
                Err(()) => {}
            }
        }
        return Err(err);
    }

    Ok(returned_settings)
}

pub fn save_settings_with_store(
    config_dir: &Path,
    settings: &AppSettings,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    save_settings_with_store_unlocked(config_dir, settings, store)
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
    let trimmed = validate_gemini_api_key(api_key)?;
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let path = config_dir.join("settings.json");
    let mut existing_disk: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();
    normalize_theme_and_ui_mode(&mut existing_disk);
    let had_keyring_key = existing_disk.api_key_in_keyring;

    let mut disk_settings = existing_disk.clone();
    disk_settings.has_api_key = false;
    disk_settings.api_key_hint = None;
    disk_settings.keyring_warning = None;

    let mut returned_settings = existing_disk;
    returned_settings.gemini_api_key = trimmed.to_string();
    returned_settings.has_api_key = true;
    returned_settings.api_key_hint = AppSettings::mask_api_key(trimmed);

    let previous_secret: Result<Option<String>, ()> = if had_keyring_key {
        store.get_secret().map_err(|_| ())
    } else {
        Ok(None)
    };

    let mut restrict_file_mode = false;
    let mut keyring_updated = false;
    match store.set_secret(trimmed) {
        Ok(()) => {
            keyring_updated = true;
            disk_settings.gemini_api_key = String::new();
            disk_settings.api_key_in_keyring = true;
            returned_settings.api_key_in_keyring = true;
            returned_settings.keyring_warning = None;
        }
        Err(err) => {
            disk_settings.gemini_api_key = trimmed.to_string();
            disk_settings.api_key_in_keyring = had_keyring_key;
            returned_settings.api_key_in_keyring = false;
            returned_settings.keyring_warning = Some(format!(
                "OS keyring unavailable ({err}); API key was saved to the local settings file."
            ));
            restrict_file_mode = true;
        }
    }

    let write_result = (|| -> Result<(), String> {
        let json_bytes = serde_json::to_vec_pretty(&disk_settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        atomic_write_with_mode(&path, &json_bytes, restrict_file_mode)
    })();

    if let Err(err) = write_result {
        if keyring_updated {
            match previous_secret {
                Ok(Some(prev)) => {
                    let _ = store.set_secret(&prev);
                }
                Ok(None) => {
                    let _ = store.delete_secret();
                }
                Err(()) => {}
            }
        }
        return Err(err);
    }

    Ok(returned_settings)
}

pub fn clear_gemini_api_key(config_dir: &Path) -> Result<AppSettings, String> {
    let store = OsKeyringStore::new();
    clear_gemini_api_key_with_store(config_dir, &store)
}

pub fn clear_gemini_api_key_with_store(
    config_dir: &Path,
    store: &dyn SecretStore,
) -> Result<AppSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(config_dir).map_err(|e| {
        format!(
            "Failed to create config directory {}: {e}",
            config_dir.display()
        )
    })?;

    let path = config_dir.join("settings.json");
    let mut current: AppSettings = fs::read_to_string(&path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();
    normalize_theme_and_ui_mode(&mut current);
    let had_keyring_key = current.api_key_in_keyring;
    let had_plaintext_key = !current.gemini_api_key.trim().is_empty();

    if had_plaintext_key {
        current.gemini_api_key = String::new();
        current.api_key_in_keyring = had_keyring_key;
        current.has_api_key = false;
        current.api_key_hint = None;
        current.keyring_warning = None;

        let scrub_bytes = serde_json::to_vec_pretty(&current)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        atomic_write(&path, &scrub_bytes)?;
    }

    if let Err(err) = store.delete_secret() {
        let plaintext_only_without_keyring_secret = had_plaintext_key
            && !had_keyring_key
            && !matches!(store.get_secret(), Ok(Some(ref s)) if !s.trim().is_empty());
        if !plaintext_only_without_keyring_secret {
            return Err(err);
        }
    }

    current.gemini_api_key = String::new();
    current.api_key_in_keyring = false;
    current.has_api_key = false;
    current.api_key_hint = None;
    current.keyring_warning = None;

    let json_bytes = serde_json::to_vec_pretty(&current)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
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
        read_calls: Mutex<usize>,
        write_calls: Mutex<usize>,
        fail_read: bool,
        fail_write: bool,
        fail_delete: bool,
    }

    impl MockSecretStore {
        fn new() -> Self {
            Self {
                secret: Mutex::new(None),
                read_calls: Mutex::new(0),
                write_calls: Mutex::new(0),
                fail_read: false,
                fail_write: false,
                fail_delete: false,
            }
        }

        fn failing(fail_read: bool, fail_write: bool, fail_delete: bool) -> Self {
            Self {
                secret: Mutex::new(None),
                read_calls: Mutex::new(0),
                write_calls: Mutex::new(0),
                fail_read,
                fail_write,
                fail_delete,
            }
        }

        fn with_secret(secret: &str, fail_read: bool, fail_write: bool, fail_delete: bool) -> Self {
            Self {
                secret: Mutex::new(Some(secret.to_string())),
                read_calls: Mutex::new(0),
                write_calls: Mutex::new(0),
                fail_read,
                fail_write,
                fail_delete,
            }
        }

        fn current(&self) -> Option<String> {
            self.secret.lock().unwrap().clone()
        }

        fn reads(&self) -> usize {
            *self.read_calls.lock().unwrap()
        }

        fn writes(&self) -> usize {
            *self.write_calls.lock().unwrap()
        }
    }

    impl SecretStore for MockSecretStore {
        fn get_secret(&self) -> Result<Option<String>, String> {
            *self.read_calls.lock().unwrap() += 1;
            if self.fail_read {
                return Err("mock keyring read error".to_string());
            }
            Ok(self.secret.lock().unwrap().clone())
        }

        fn set_secret(&self, secret: &str) -> Result<(), String> {
            *self.write_calls.lock().unwrap() += 1;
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
        assert_eq!(
            default_loaded.default_gemini_voice,
            expected.default_gemini_voice
        );
        assert_eq!(
            default_loaded.default_original_gain,
            expected.default_original_gain
        );
        assert!(!default_loaded.api_key_in_keyring);

        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("settings.json"), b"{not valid json").unwrap();
        let corrupt_loaded = load_settings_with_store(&config_dir, &store);
        assert_eq!(
            corrupt_loaded.default_edge_voice_tr,
            expected.default_edge_voice_tr
        );
        assert!(!corrupt_loaded.api_key_in_keyring);
    }

    #[test]
    fn save_and_reload_settings_roundtrip_keeps_disk_free_of_api_key() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let archive_dir = dir.path().join("KabinArchive");
        let archive_dir_str = archive_dir.to_string_lossy().to_string();
        let store = MockSecretStore::new();

        let custom = AppSettings {
            gemini_api_key: "test-key-123".to_string(),
            preferred_mic_id: "mic-usb-01".to_string(),
            default_original_gain: 0.25,
            default_translation_gain: 0.90,
            noise_suppression: true,
            output_dir: Some(archive_dir_str.clone()),
            ..Default::default()
        };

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
        assert_eq!(
            reloaded.output_dir.as_deref(),
            Some(archive_dir_str.as_str())
        );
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
        assert_eq!(loaded.default_edge_voice_en, "en-US-AriaNeural");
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
    fn load_settings_migrates_deprecated_edge_voices_and_preserves_valid_ones() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();
        let store = MockSecretStore::new();

        for deprecated in [
            "en-US-AndrewMultilingualNeural",
            "en-US-AvaMultilingualNeural",
            "  ",
        ] {
            let json = format!(r#"{{"defaultEdgeVoiceEn": "{deprecated}"}}"#);
            fs::write(config_dir.join("settings.json"), json).unwrap();
            let loaded = load_settings_with_store(&config_dir, &store);
            assert_eq!(
                loaded.default_edge_voice_en, "en-US-AriaNeural",
                "expected '{deprecated}' to migrate to Aria"
            );
        }

        fs::write(
            config_dir.join("settings.json"),
            r#"{"defaultEdgeVoiceEn": "en-GB-RyanNeural"}"#,
        )
        .unwrap();
        let loaded = load_settings_with_store(&config_dir, &store);
        assert_eq!(loaded.default_edge_voice_en, "en-GB-RyanNeural");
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

        let custom = AppSettings {
            gemini_api_key: "fallback-key-789".to_string(),
            ..Default::default()
        };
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

    #[test]
    fn clear_gemini_api_key_propagates_keyring_delete_error() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();
        let disk_state = AppSettings {
            gemini_api_key: "AIzaStalePlaintext".to_string(),
            api_key_in_keyring: true,
            ..Default::default()
        };
        fs::write(
            config_dir.join("settings.json"),
            serde_json::to_vec_pretty(&disk_state).unwrap(),
        )
        .unwrap();
        let failing_delete_store =
            MockSecretStore::with_secret("AIzaInKeyring", false, false, true);

        let err = clear_gemini_api_key_with_store(&config_dir, &failing_delete_store);
        assert!(err.is_err());
        let raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        let parsed: AppSettings = serde_json::from_str(&raw).unwrap();
        assert!(parsed.api_key_in_keyring);
        assert!(parsed.gemini_api_key.is_empty());

        let retry_err = clear_gemini_api_key_with_store(&config_dir, &failing_delete_store);
        assert!(retry_err.is_err());

        let working_store = MockSecretStore::with_secret("AIzaInKeyring", false, false, false);
        let cleared = clear_gemini_api_key_with_store(&config_dir, &working_store).unwrap();
        assert!(!cleared.api_key_in_keyring);
        assert!(working_store.current().is_none());
        let final_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        let final_parsed: AppSettings = serde_json::from_str(&final_raw).unwrap();
        assert!(!final_parsed.api_key_in_keyring);
    }

    #[test]
    fn clear_gemini_api_key_does_not_resurrect_legacy_plaintext_key() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();
        let legacy = AppSettings {
            gemini_api_key: "AIzaLegacyPlaintextKey9999".to_string(),
            api_key_in_keyring: false,
            ..Default::default()
        };
        fs::write(
            config_dir.join("settings.json"),
            serde_json::to_vec_pretty(&legacy).unwrap(),
        )
        .unwrap();

        let store = MockSecretStore::new();
        let cleared = clear_gemini_api_key_with_store(&config_dir, &store).unwrap();
        assert!(!cleared.has_api_key);
        assert!(!cleared.api_key_in_keyring);
        assert!(cleared.gemini_api_key.is_empty());
        assert_eq!(store.writes(), 0);
        assert_eq!(store.current(), None);

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        assert!(!disk_raw.contains("AIzaLegacyPlaintextKey9999"));

        let reloaded = load_settings_with_store(&config_dir, &store);
        assert!(!reloaded.has_api_key);
        assert!(reloaded.gemini_api_key.is_empty());
    }

    #[test]
    fn clear_gemini_api_key_scrubs_plaintext_fallback_when_keyring_unavailable() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let unavailable_store = MockSecretStore::failing(true, true, true);

        let saved = set_gemini_api_key_with_store(
            &config_dir,
            "AIzaPlaintextFallback88",
            &unavailable_store,
        )
        .unwrap();
        assert!(!saved.api_key_in_keyring);
        assert!(saved.has_api_key);

        let cleared = clear_gemini_api_key_with_store(&config_dir, &unavailable_store).unwrap();
        assert!(!cleared.has_api_key);
        assert!(cleared.gemini_api_key.is_empty());

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        assert!(!disk_raw.contains("AIzaPlaintextFallback88"));
    }

    #[test]
    fn save_settings_preserves_keyring_without_rewriting_on_unrelated_change() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let init_store = MockSecretStore::new();

        let saved =
            set_gemini_api_key_with_store(&config_dir, "AIzaKeepInKeyring1234", &init_store)
                .unwrap();
        assert!(saved.api_key_in_keyring);

        let write_failing_store =
            MockSecretStore::with_secret("AIzaKeepInKeyring1234", false, true, false);
        let mut updated = saved.redacted_for_ui();
        updated.hide_text_during_practice = false;

        let preserved =
            save_settings_with_store(&config_dir, &updated, &write_failing_store).unwrap();
        assert_eq!(write_failing_store.writes(), 0);
        assert!(preserved.api_key_in_keyring);
        assert!(preserved.has_api_key);
        assert_eq!(preserved.gemini_api_key, "AIzaKeepInKeyring1234");
        assert!(preserved.keyring_warning.is_none());

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        assert!(!disk_raw.contains("AIzaKeepInKeyring1234"));

        let read_failing_store = MockSecretStore::failing(true, true, false);
        let degraded = load_settings_with_store(&config_dir, &read_failing_store);
        assert!(degraded.api_key_in_keyring);
        assert!(degraded.keyring_warning.is_some());
    }

    #[test]
    fn validate_output_dir_rejects_unc_device_and_double_slash_and_allows_var_folders() {
        for bad in [
            r"\\attacker\share\kabin",
            r"\\.\C:\Windows",
            r"\\?\C:\Windows",
            r"\\?\UNC\attacker\share",
            r"C:\\\\Windows\NewSub",
            "//etc/newsub",
            "/var",
            "/var/log",
            "/var/db/kabin",
            "/var/run/kabin",
            "/var/root/kabin",
            "/var/lib/kabin",
            "/private/var/log",
        ] {
            assert!(
                validate_output_dir(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }

        assert!(!is_blocked_system_or_root_path(Path::new(
            "/var/folders/ab/cd1234/T/KabinValidOutput"
        )));
        assert!(!is_blocked_system_or_root_path(Path::new(
            "/private/var/folders/ab/cd1234/T/KabinValidOutput"
        )));
        assert!(is_blocked_system_or_root_path(Path::new("//etc/newsub")));
        assert!(is_blocked_system_or_root_path(Path::new(
            r"C:\\\\Windows\NewSub"
        )));
        assert!(is_blocked_system_or_root_path(Path::new("/var/log/kabin")));
    }

    #[test]
    fn save_settings_rejects_invalid_output_dirs() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        for bad in [
            "",
            "   ",
            "relative/path",
            "C:\\",
            "C:/",
            "/",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Program Files",
            "C:\\Program Files (x86)\\App",
            "C:\\ProgramData\\Kabin",
            "/etc",
            "/usr/local",
            "/System/Library",
            "/proc",
            "/sys",
        ] {
            let s = AppSettings {
                output_dir: Some(bad.to_string()),
                ..Default::default()
            };
            assert!(
                save_settings_with_store(&config_dir, &s, &store).is_err(),
                "expected output_dir '{bad}' to be rejected"
            );
        }

        let valid_dir = dir.path().join("KabinValidOutput");
        fs::create_dir_all(&valid_dir).unwrap();
        let ok_settings = AppSettings {
            output_dir: Some(valid_dir.to_string_lossy().to_string()),
            ..Default::default()
        };
        assert!(save_settings_with_store(&config_dir, &ok_settings, &store).is_ok());
    }

    #[test]
    fn load_settings_without_secret_reads_output_dir_without_keyring_and_scrubs_key() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&config_dir).unwrap();
        let custom_out = dir.path().join("my_sessions");

        let s = AppSettings {
            gemini_api_key: "plaintext-secret-on-disk".to_string(),
            output_dir: Some(custom_out.to_string_lossy().to_string()),
            ..Default::default()
        };
        fs::write(
            config_dir.join("settings.json"),
            serde_json::to_vec_pretty(&s).unwrap(),
        )
        .unwrap();

        let loaded = load_settings_without_secret(&config_dir);
        assert!(loaded.gemini_api_key.is_empty());
        assert_eq!(
            loaded.output_dir.as_deref(),
            Some(custom_out.to_string_lossy().as_ref())
        );
    }

    #[test]
    fn keyring_write_failure_surfaces_explicit_warning() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let failing_write_store = MockSecretStore::failing(false, true, false);

        let saved =
            set_gemini_api_key_with_store(&config_dir, "AIzaFallbackKey1234", &failing_write_store)
                .unwrap();
        assert!(!saved.api_key_in_keyring);
        assert!(saved.keyring_warning.is_some());
        assert_eq!(failing_write_store.reads(), 0);
    }

    #[test]
    fn set_gemini_api_key_skips_keyring_reads_and_preserves_flag_on_write_failure() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let init_store = MockSecretStore::new();

        let first =
            set_gemini_api_key_with_store(&config_dir, "AIzaOriginalKey1111", &init_store).unwrap();
        assert!(first.api_key_in_keyring);
        assert_eq!(init_store.reads(), 0);
        assert_eq!(init_store.writes(), 1);

        let failing_overwrite =
            MockSecretStore::with_secret("AIzaOriginalKey1111", false, true, true);
        let fallback =
            set_gemini_api_key_with_store(&config_dir, "AIzaReplacement2222", &failing_overwrite)
                .unwrap();
        assert!(!fallback.api_key_in_keyring);
        assert!(fallback.keyring_warning.is_some());
        assert_eq!(failing_overwrite.reads(), 1);

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        let disk_parsed: AppSettings = serde_json::from_str(&disk_raw).unwrap();
        assert!(disk_parsed.api_key_in_keyring);
        assert!(clear_gemini_api_key_with_store(&config_dir, &failing_overwrite).is_err());
    }

    #[test]
    fn validate_output_dir_rejects_applications_system_dirs_and_bare_user_homes() {
        for bad in [
            "/Applications",
            "/Applications/Kabin.app",
            "/opt",
            "/opt/kabin",
            "/mnt",
            "/mnt/data",
            "/Volumes",
            "/Volumes/External",
            "/root",
            "/root/kabin",
            "/dev",
            "/dev/shm",
            "/boot",
            "/boot/efi",
            r"C:\Users",
            r"C:\Users\alice",
            "/Users",
            "/Users/alice",
            "/home",
            "/home/alice",
        ] {
            assert!(
                validate_output_dir(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
            assert!(
                is_blocked_system_or_root_path(Path::new(bad)),
                "expected is_blocked_system_or_root_path('{bad}') to be true"
            );
        }

        for allowed in [
            r"C:\Users\alice\Documents\Kabin",
            "/Users/alice/Documents/Kabin",
            "/home/alice/Kabin",
            "/var/folders/ab/cd1234/T/Kabin",
            "/private/var/folders/ab/cd1234/T/Kabin",
        ] {
            assert!(
                !is_blocked_system_or_root_path(Path::new(allowed)),
                "expected is_blocked_system_or_root_path('{allowed}') to be false"
            );
        }
    }

    #[test]
    fn save_settings_during_keyring_outage_preserves_api_key_in_keyring_flag() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let init_store = MockSecretStore::new();

        let step1 =
            set_gemini_api_key_with_store(&config_dir, "AIzaKeyA_Original", &init_store).unwrap();
        assert!(step1.api_key_in_keyring);
        assert_eq!(init_store.current().as_deref(), Some("AIzaKeyA_Original"));

        let outage_store = MockSecretStore::with_secret("AIzaKeyA_Original", true, true, true);

        let step3 =
            set_gemini_api_key_with_store(&config_dir, "AIzaKeyB_Fallback", &outage_store).unwrap();
        assert!(!step3.api_key_in_keyring);
        assert!(step3.has_api_key);
        assert!(step3.keyring_warning.is_some());

        let mut unrelated = step3.redacted_for_ui();
        unrelated.hide_text_during_practice = false;
        let step4 = save_settings_with_store(&config_dir, &unrelated, &outage_store).unwrap();
        assert!(!step4.api_key_in_keyring);
        assert!(step4.has_api_key);
        assert_eq!(step4.gemini_api_key, "AIzaKeyB_Fallback");
        assert!(!step4.hide_text_during_practice);

        let disk_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        let disk_parsed: AppSettings = serde_json::from_str(&disk_raw).unwrap();
        assert!(disk_parsed.api_key_in_keyring);
        assert_eq!(disk_parsed.gemini_api_key, "AIzaKeyB_Fallback");

        let step5 = clear_gemini_api_key_with_store(&config_dir, &outage_store);
        assert!(step5.is_err());

        let after_failed_clear_raw = fs::read_to_string(config_dir.join("settings.json")).unwrap();
        let after_failed_clear: AppSettings =
            serde_json::from_str(&after_failed_clear_raw).unwrap();
        assert!(after_failed_clear.api_key_in_keyring);
        assert!(after_failed_clear.gemini_api_key.is_empty());

        let recovered_store =
            MockSecretStore::with_secret("AIzaKeyA_Original", false, false, false);
        let cleared = clear_gemini_api_key_with_store(&config_dir, &recovered_store).unwrap();
        assert!(!cleared.api_key_in_keyring);
        assert!(recovered_store.current().is_none());
    }

    #[test]
    fn validate_output_dir_rejects_hidden_sensitive_and_autostart_directories() {
        let dir = tempdir().unwrap();

        for bad in [
            r"C:\Users\alice\.ssh",
            r"C:\Users\alice\.ssh\kabin",
            r"C:\Users\alice\.aws",
            r"C:\Users\alice\.gnupg",
            r"C:\Users\alice\.kube",
            r"C:\Users\alice\.docker",
            r"C:\Users\alice\repo\.git",
            r"C:\Users\alice\.config\autostart",
            "/Users/alice/.ssh",
            "/Users/alice/.aws/profiles",
            "/home/alice/project/.git",
            "/Users/alice/Library/LaunchAgents",
            "/Users/alice/Library/LaunchAgents/sub",
            "/Users/alice/Library/LaunchDaemons",
            r"C:\Users\alice\AppData\Roaming\Microsoft\Windows\Start Menu",
            r"C:\Users\alice\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup",
            r"C:\Users\alice\AppData\Roaming\Microsoft\Windows\Startup",
            r"C:\Users\alice\AppData\Local\Startup",
        ] {
            assert!(
                validate_output_dir(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
            assert!(
                is_blocked_system_or_root_path(Path::new(bad)),
                "expected is_blocked_system_or_root_path('{bad}') to be true"
            );
        }

        let hidden_in_temp = dir.path().join(".ssh");
        fs::create_dir_all(&hidden_in_temp).unwrap();
        assert!(validate_output_dir(&hidden_in_temp.to_string_lossy()).is_err());

        let allowed_normal = dir.path().join("KabinRecordings");
        fs::create_dir_all(&allowed_normal).unwrap();
        assert!(validate_output_dir(&allowed_normal.to_string_lossy()).is_ok());

        let allowed_startup_docs = r"C:\Users\alice\Documents\Startup";
        assert!(!is_blocked_system_or_root_path(Path::new(
            allowed_startup_docs
        )));
    }

    #[test]
    fn validate_output_dir_does_not_echo_symlink_target_when_resolved_path_is_blocked() {
        let dir = tempdir().unwrap();
        let hidden_target = dir.path().join(".ssh");
        fs::create_dir_all(&hidden_target).unwrap();
        let link_path = dir.path().join("innocent_link");

        #[cfg(unix)]
        let linked = {
            std::os::unix::fs::symlink(&hidden_target, &link_path).unwrap();
            true
        };
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&hidden_target, &link_path).is_ok();

        if linked {
            let err = validate_output_dir(&link_path.to_string_lossy()).unwrap_err();
            assert!(!err.contains(".ssh"));
            assert_eq!(
                err,
                "Geçersiz çıktı klasörü (sistem veya kök dizini kullanılamaz)."
            );
        }
    }

    #[test]
    fn validate_output_dir_rejects_trailing_dots_and_spaces_on_blocked_segments() {
        for bad in [
            r"C:\Windows.\NewSub",
            r"C:\Windows \NewSub",
            r"C:\Users\alice\...\Kabin",
            r"C:\Users\alice\.ssh.\Kabin",
        ] {
            assert!(
                is_blocked_system_or_root_path(Path::new(bad)),
                "expected '{bad}' to be blocked"
            );
            assert!(
                validate_output_dir(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn set_gemini_api_key_rolls_back_keyring_when_settings_write_fails() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        fs::create_dir_all(config_dir.join("settings.json")).unwrap();
        let store = MockSecretStore::new();

        let err = set_gemini_api_key_with_store(&config_dir, "AIzaShouldRollback123", &store);
        assert!(err.is_err());
        assert_eq!(store.current(), None);
    }

    #[test]
    fn validate_gemini_api_key_and_settings_bounds_reject_malformed_inputs() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();
        let failing_store = MockSecretStore::failing(false, true, false);
        let oversized_key = "A".repeat(513);
        let max_valid_key = "A".repeat(512);

        assert!(validate_gemini_api_key(&max_valid_key).is_ok());

        for bad_key in [
            "",
            "   ",
            "AIza has space",
            "AIza\ttab",
            "AIza\nnewline",
            "AIza\rcarriage",
            "AIza\x07bell",
            "AIza\x7fdel",
            "AIzaNonAsciiğ",
            oversized_key.as_str(),
        ] {
            assert!(validate_gemini_api_key(bad_key).is_err());
            assert!(set_gemini_api_key_with_store(&config_dir, bad_key, &store).is_err());
            assert!(set_gemini_api_key_with_store(&config_dir, bad_key, &failing_store).is_err());
            if !bad_key.trim().is_empty() {
                let bad_settings = AppSettings {
                    gemini_api_key: bad_key.to_string(),
                    ..Default::default()
                };
                assert!(save_settings_with_store(&config_dir, &bad_settings, &store).is_err());
                assert!(
                    save_settings_with_store(&config_dir, &bad_settings, &failing_store).is_err()
                );
            }
        }
        assert_eq!(store.writes(), 0);
        assert!(!config_dir.join("settings.json").exists());

        for bad_gain in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -0.01, 2.01] {
            let bad_orig = AppSettings {
                default_original_gain: bad_gain,
                ..Default::default()
            };
            assert!(save_settings_with_store(&config_dir, &bad_orig, &store).is_err());

            let bad_trans = AppSettings {
                default_translation_gain: bad_gain,
                ..Default::default()
            };
            assert!(save_settings_with_store(&config_dir, &bad_trans, &store).is_err());
        }

        let too_long = "x".repeat(513);
        for mutated in [
            AppSettings {
                preferred_mic_id: too_long.clone(),
                ..Default::default()
            },
            AppSettings {
                default_gemini_voice: too_long.clone(),
                ..Default::default()
            },
            AppSettings {
                default_gemini_model: too_long.clone(),
                ..Default::default()
            },
            AppSettings {
                default_edge_voice_en: too_long.clone(),
                ..Default::default()
            },
            AppSettings {
                default_edge_voice_tr: too_long,
                ..Default::default()
            },
        ] {
            assert!(save_settings_with_store(&config_dir, &mutated, &store).is_err());
        }
    }

    #[test]
    fn save_settings_rolls_back_keyring_on_write_failure_and_skips_premature_migration() {
        let dir = tempdir().unwrap();
        let blocked_config_dir = dir.path().join("blocked_config");
        fs::create_dir_all(blocked_config_dir.join("settings.json")).unwrap();

        let empty_store = MockSecretStore::new();
        let incoming = AppSettings {
            gemini_api_key: "AIzaRollbackToNone123".to_string(),
            ..Default::default()
        };
        assert!(save_settings_with_store(&blocked_config_dir, &incoming, &empty_store).is_err());
        assert_eq!(empty_store.current(), None);

        let prior_store = MockSecretStore::with_secret("AIzaPriorSecret999", false, false, false);
        assert!(save_settings_with_store(&blocked_config_dir, &incoming, &prior_store).is_err());
        assert_eq!(prior_store.current().as_deref(), Some("AIzaPriorSecret999"));

        let legacy_dir = dir.path().join("legacy_config");
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::write(
            legacy_dir.join("settings.json"),
            r#"{"geminiApiKey":"AIzaLegacyOnDisk111","apiKeyInKeyring":false}"#,
        )
        .unwrap();
        let untouched_store = MockSecretStore::new();
        let invalid_update = AppSettings {
            default_original_gain: f32::NAN,
            ..Default::default()
        };
        assert!(save_settings_with_store(&legacy_dir, &invalid_update, &untouched_store).is_err());
        assert_eq!(untouched_store.writes(), 0);
        assert_eq!(untouched_store.current(), None);
    }

    #[test]
    fn clear_gemini_api_key_propagates_delete_error_when_settings_file_missing_or_corrupt() {
        let dir = tempdir().unwrap();
        let missing_dir = dir.path().join("missing_config");
        let store = MockSecretStore::with_secret("AIzaOrphanKeyInKeyring", false, false, true);
        assert!(clear_gemini_api_key_with_store(&missing_dir, &store).is_err());

        let corrupt_dir = dir.path().join("corrupt_config");
        fs::create_dir_all(&corrupt_dir).unwrap();
        fs::write(corrupt_dir.join("settings.json"), b"{corrupt json").unwrap();
        assert!(clear_gemini_api_key_with_store(&corrupt_dir, &store).is_err());

        let stale_flag_dir = dir.path().join("stale_flag_config");
        fs::create_dir_all(&stale_flag_dir).unwrap();
        fs::write(
            stale_flag_dir.join("settings.json"),
            r#"{"geminiApiKey":"AIzaPlaintextAlsoPresent","apiKeyInKeyring":false}"#,
        )
        .unwrap();
        assert!(clear_gemini_api_key_with_store(&stale_flag_dir, &store).is_err());
    }

    #[test]
    fn validate_output_dir_rejects_dangling_symlink_and_child_paths() {
        let dir = tempdir().unwrap();
        let missing_blocked_target = dir.path().join(".ssh").join("not_yet_created");
        let dangling_link = dir.path().join("innocent_dangling_link");

        #[cfg(unix)]
        let linked = {
            std::os::unix::fs::symlink(&missing_blocked_target, &dangling_link).unwrap();
            true
        };
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&missing_blocked_target, &dangling_link)
            .is_ok()
            || std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &dangling_link.to_string_lossy(),
                    &missing_blocked_target.to_string_lossy(),
                ])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);

        if linked {
            assert!(!dangling_link.exists());
            assert!(fs::symlink_metadata(&dangling_link).is_ok());
            assert!(validate_output_dir(&dangling_link.to_string_lossy()).is_err());
            let child_under_dangling = dangling_link.join("KabinSessions");
            assert!(validate_output_dir(&child_under_dangling.to_string_lossy()).is_err());
        }
    }

    #[test]
    fn theme_and_ui_mode_validate_persist_and_normalize_on_load() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let store = MockSecretStore::new();

        for &theme in VALID_THEMES {
            for &ui_mode in VALID_UI_MODES {
                let candidate = AppSettings {
                    theme: theme.to_string(),
                    ui_mode: ui_mode.to_string(),
                    ..Default::default()
                };
                let saved = save_settings_with_store(&config_dir, &candidate, &store).unwrap();
                assert_eq!(saved.theme, theme);
                assert_eq!(saved.ui_mode, ui_mode);

                let reloaded = load_settings_with_store(&config_dir, &store);
                assert_eq!(reloaded.theme, theme);
                assert_eq!(reloaded.ui_mode, ui_mode);
            }
        }

        for bad_theme in ["", "dark", "BOOTH-DARK", "midnight"] {
            let bad = AppSettings {
                theme: bad_theme.to_string(),
                ..Default::default()
            };
            assert!(save_settings_with_store(&config_dir, &bad, &store).is_err());
        }

        for bad_mode in ["", "compact", "DETAILED", "pro"] {
            let bad = AppSettings {
                ui_mode: bad_mode.to_string(),
                ..Default::default()
            };
            assert!(save_settings_with_store(&config_dir, &bad, &store).is_err());
        }

        for &ui_language in VALID_UI_LANGUAGES {
            let candidate = AppSettings {
                ui_language: ui_language.to_string(),
                ..Default::default()
            };
            let saved = save_settings_with_store(&config_dir, &candidate, &store).unwrap();
            assert_eq!(saved.ui_language, ui_language);

            let reloaded = load_settings_with_store(&config_dir, &store);
            assert_eq!(reloaded.ui_language, ui_language);
        }

        for bad_lang in ["", "TR", "EN", "fr", "en-US"] {
            let bad = AppSettings {
                ui_language: bad_lang.to_string(),
                ..Default::default()
            };
            assert!(save_settings_with_store(&config_dir, &bad, &store).is_err());
        }

        fs::write(
            config_dir.join("settings.json"),
            r#"{"theme":"unknown-theme","uiMode":"unknown-mode","uiLanguage":"unknown-lang","preferredMicId":"mic-x"}"#,
        )
        .unwrap();
        let normalized = load_settings_with_store(&config_dir, &store);
        assert_eq!(normalized.theme, DEFAULT_THEME);
        assert_eq!(normalized.ui_mode, DEFAULT_UI_MODE);
        assert_eq!(normalized.ui_language, DEFAULT_UI_LANGUAGE);
        assert_eq!(normalized.preferred_mic_id, "mic-x");

        let normalized_no_secret = load_settings_without_secret(&config_dir);
        assert_eq!(normalized_no_secret.theme, DEFAULT_THEME);
        assert_eq!(normalized_no_secret.ui_mode, DEFAULT_UI_MODE);
        assert_eq!(normalized_no_secret.ui_language, DEFAULT_UI_LANGUAGE);
    }
}
