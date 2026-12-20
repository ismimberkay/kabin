use std::fs;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::{DateTime, Local};
use uuid::Uuid;

use crate::models::{SaveSessionPayload, SessionMetadata, UpdateMixPayload};
use crate::storage::atomic_write;

pub fn sanitize_folder_slug(title: &str) -> String {
    let mut result = String::new();
    let mut prev_dash = false;

    for ch in title.chars() {
        let mapped = match ch {
            'ç' | 'Ç' => Some('c'),
            'ğ' | 'Ğ' => Some('g'),
            'ı' | 'İ' | 'I' => Some('i'),
            'ö' | 'Ö' => Some('o'),
            'ş' | 'Ş' => Some('s'),
            'ü' | 'Ü' => Some('u'),
            c if c.is_ascii_alphanumeric() => Some(c.to_ascii_lowercase()),
            _ => None,
        };

        match mapped {
            Some(c) => {
                result.push(c);
                prev_dash = false;
            }
            None => {
                if !result.is_empty() && !prev_dash {
                    result.push('-');
                    prev_dash = true;
                }
            }
        }
    }

    let trimmed = result.trim_matches('-');
    let capped: String = trimmed.chars().take(48).collect();
    let final_slug = capped.trim_matches('-');

    if final_slug.is_empty() {
        "oturum".to_string()
    } else {
        final_slug.to_string()
    }
}

pub fn next_attempt_folder(sessions_dir: &Path, slug: &str) -> (u32, String, PathBuf) {
    let prefix = format!("{slug}_deneme-");
    let mut max_attempt = 0u32;

    if let Ok(entries) = fs::read_dir(sessions_dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if let Some(suffix) = name.strip_prefix(&prefix) {
                    if let Ok(num) = suffix.parse::<u32>() {
                        if num > max_attempt {
                            max_attempt = num;
                        }
                    }
                }
            }
        }
    }

    let mut attempt = max_attempt.saturating_add(1);
    loop {
        let folder_name = format!("{slug}_deneme-{attempt:02}");
        let full_path = sessions_dir.join(&folder_name);
        if !full_path.exists() {
            return (attempt, folder_name, full_path);
        }
        attempt = attempt.saturating_add(1);
    }
}

fn decode_base64_audio(input: &str) -> Result<Vec<u8>, String> {
    let raw = if input.starts_with("data:") {
        input
            .split_once(";base64,")
            .map(|(_, b64)| b64)
            .unwrap_or(input)
    } else {
        input
    };
    BASE64_STANDARD
        .decode(raw.trim())
        .map_err(|e| format!("Failed to decode base64 audio: {e}"))
}

pub fn save_session(
    sessions_dir: &Path,
    cache_dir: &Path,
    payload: SaveSessionPayload,
) -> Result<SessionMetadata, String> {
    fs::create_dir_all(sessions_dir).map_err(|e| {
        format!(
            "Failed to create sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let canonical_cache_dir = fs::canonicalize(cache_dir).map_err(|_| {
        "TTS önbellek klasörü bulunamadı; ses dosyası doğrulanamadı.".to_string()
    })?;
    let tts_src = fs::canonicalize(Path::new(&payload.tts_audio_path)).map_err(|_| {
        format!(
            "Original TTS audio file not found: {}",
            payload.tts_audio_path
        )
    })?;
    if !tts_src.is_file()
        || !tts_src.starts_with(&canonical_cache_dir)
        || tts_src == canonical_cache_dir
    {
        return Err(
            "Geçersiz TTS ses yolu: yalnızca uygulama önbelleğindeki ses dosyaları kaydedilebilir."
                .to_string(),
        );
    }

    let clean_bytes = decode_base64_audio(&payload.clean_wav_base64)?;
    let mix_bytes = decode_base64_audio(&payload.mix_wav_base64)?;

    let slug = sanitize_folder_slug(&payload.source_title);
    let (attempt_number, folder_name, folder_path) = next_attempt_folder(sessions_dir, &slug);

    fs::create_dir_all(&folder_path).map_err(|e| {
        format!(
            "Failed to create session directory {}: {e}",
            folder_path.display()
        )
    })?;

    let result = (|| -> Result<SessionMetadata, String> {
        let ext = tts_src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .filter(|e| !e.is_empty())
            .unwrap_or_else(|| "wav".to_string());

        let original_audio_path = folder_path.join(format!("original.{ext}"));
        fs::copy(&tts_src, &original_audio_path).map_err(|e| {
            format!(
                "Failed to copy original TTS audio to {}: {e}",
                original_audio_path.display()
            )
        })?;

        let clean_audio_path = folder_path.join("clean.wav");
        atomic_write(&clean_audio_path, &clean_bytes)?;

        let mix_audio_path = folder_path.join("mix.wav");
        atomic_write(&mix_audio_path, &mix_bytes)?;

        let metadata = SessionMetadata {
            id: Uuid::new_v4().to_string(),
            folder_name,
            folder_path: folder_path.to_string_lossy().to_string(),
            source_title: payload.source_title,
            attempt_number,
            created_at: Local::now().to_rfc3339(),
            language: payload.language,
            speed: payload.speed,
            tone: payload.tone,
            engine_used: payload.engine_used,
            source_text: payload.source_text,
            original_audio_path: original_audio_path.to_string_lossy().to_string(),
            clean_audio_path: clean_audio_path.to_string_lossy().to_string(),
            mix_audio_path: mix_audio_path.to_string_lossy().to_string(),
            original_gain: payload.original_gain,
            translation_gain: payload.translation_gain,
            sync_offset_ms: payload.sync_offset_ms,
            normalize: payload.normalize,
            stereo_split: payload.stereo_split,
            duration_sec: payload.duration_sec,
        };

        let json_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize session metadata: {e}"))?;
        let meta_path = folder_path.join("session.json");
        atomic_write(&meta_path, &json_bytes)?;

        Ok(metadata)
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(&folder_path);
    }

    result
}

pub fn update_session_mix(
    sessions_dir: &Path,
    payload: UpdateMixPayload,
) -> Result<SessionMetadata, String> {
    if !sessions_dir.exists() {
        return Err(format!("Session not found: {}", payload.session_id));
    }

    let mix_bytes = decode_base64_audio(&payload.mix_wav_base64)?;

    let entries = fs::read_dir(sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    for entry in entries.flatten() {
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let meta_path = folder_path.join("session.json");
        let Ok(content) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(mut metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };
        if metadata.id != payload.session_id {
            continue;
        }

        let mix_path = folder_path.join("mix.wav");
        atomic_write(&mix_path, &mix_bytes)?;

        metadata.mix_audio_path = mix_path.to_string_lossy().to_string();
        metadata.original_gain = payload.original_gain;
        metadata.translation_gain = payload.translation_gain;
        metadata.sync_offset_ms = payload.sync_offset_ms;
        metadata.normalize = payload.normalize;
        metadata.stereo_split = payload.stereo_split;

        let json_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize updated session metadata: {e}"))?;
        atomic_write(&meta_path, &json_bytes)?;

        return Ok(metadata);
    }

    Err(format!("Session not found: {}", payload.session_id))
}

pub fn update_session_mix_settings(
    sessions_dir: &Path,
    session_id: &str,
    original_gain: f32,
    translation_gain: f32,
    sync_offset_ms: i32,
    normalize: bool,
    stereo_split: bool,
) -> Result<SessionMetadata, String> {
    if !sessions_dir.exists() {
        return Err(format!("Session not found: {session_id}"));
    }

    let entries = fs::read_dir(sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    for entry in entries.flatten() {
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let meta_path = folder_path.join("session.json");
        let Ok(content) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(mut metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };
        if metadata.id != session_id {
            continue;
        }

        metadata.original_gain = original_gain;
        metadata.translation_gain = translation_gain;
        metadata.sync_offset_ms = sync_offset_ms;
        metadata.normalize = normalize;
        metadata.stereo_split = stereo_split;

        let json_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize updated session metadata: {e}"))?;
        atomic_write(&meta_path, &json_bytes)?;

        return Ok(metadata);
    }

    Err(format!("Session not found: {session_id}"))
}

pub fn save_session_mp3(
    sessions_dir: &Path,
    session_id: &str,
    file_name: &str,
    mp3_base64: &str,
) -> Result<String, String> {
    match file_name {
        "clean.mp3" | "mix.mp3" => {}
        _ => return Err(format!("Unsupported MP3 file name: {file_name}")),
    }

    if !sessions_dir.exists() {
        return Err(format!("Session not found: {session_id}"));
    }

    let mp3_bytes = decode_base64_audio(mp3_base64)?;
    if mp3_bytes.is_empty() {
        return Err("MP3 audio data is empty".to_string());
    }

    let entries = fs::read_dir(sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    for entry in entries.flatten() {
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let meta_path = folder_path.join("session.json");
        let Ok(content) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };
        if metadata.id != session_id {
            continue;
        }

        let target_path = folder_path.join(file_name);
        atomic_write(&target_path, &mp3_bytes)?;
        return Ok(target_path.to_string_lossy().to_string());
    }

    Err(format!("Session not found: {session_id}"))
}

pub fn list_sessions(sessions_dir: &Path) -> Result<Vec<SessionMetadata>, String> {
    if !sessions_dir.exists() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let mut sessions = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let meta_path = path.join("session.json");
        if let Ok(content) = fs::read_to_string(&meta_path) {
            if let Ok(metadata) = serde_json::from_str::<SessionMetadata>(&content) {
                sessions.push(metadata);
            }
        }
    }

    sessions.sort_by(|a, b| {
        let ta = DateTime::parse_from_rfc3339(&a.created_at).ok();
        let tb = DateTime::parse_from_rfc3339(&b.created_at).ok();
        let time_ord = match (ta, tb) {
            (Some(da), Some(db)) => db.cmp(&da),
            _ => b.created_at.cmp(&a.created_at),
        };
        time_ord
            .then_with(|| b.attempt_number.cmp(&a.attempt_number))
            .then_with(|| b.folder_name.cmp(&a.folder_name))
    });

    Ok(sessions)
}

fn verify_contained_session_folder(
    canonical_sessions_dir: &Path,
    candidate_folder: &Path,
) -> Result<PathBuf, String> {
    let canonical_folder = fs::canonicalize(candidate_folder).map_err(|e| {
        format!(
            "Failed to resolve session directory {}: {e}",
            candidate_folder.display()
        )
    })?;

    if canonical_folder == canonical_sessions_dir
        || !canonical_folder.starts_with(canonical_sessions_dir)
        || canonical_folder.parent() != Some(canonical_sessions_dir)
    {
        return Err(format!(
            "Refusing to trash path outside sessions directory: {}",
            candidate_folder.display()
        ));
    }

    Ok(canonical_folder)
}

pub fn trash_session_with<F>(
    sessions_dir: &Path,
    session_id: &str,
    trash_fn: F,
) -> Result<Vec<SessionMetadata>, String>
where
    F: FnOnce(&Path) -> Result<(), String>,
{
    let trimmed_id = session_id.trim();
    if trimmed_id.is_empty() {
        return Err("Session ID cannot be empty".to_string());
    }

    if !sessions_dir.exists() {
        return Err(format!("Session not found: {trimmed_id}"));
    }

    let canonical_sessions_dir = fs::canonicalize(sessions_dir).map_err(|e| {
        format!(
            "Failed to resolve sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let entries = fs::read_dir(&canonical_sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    for entry in entries.flatten() {
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let meta_path = folder_path.join("session.json");
        let Ok(content) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };
        if metadata.id != trimmed_id {
            continue;
        }

        let canonical_folder =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)?;
        trash_fn(&canonical_folder)?;
        return list_sessions(sessions_dir);
    }

    Err(format!("Session not found: {trimmed_id}"))
}

pub fn trash_session(sessions_dir: &Path, session_id: &str) -> Result<Vec<SessionMetadata>, String> {
    trash_session_with(sessions_dir, session_id, |folder_path| {
        trash::delete(folder_path)
            .map_err(|e| format!("Failed to move session to Recycle Bin: {e}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::cache::{clear_cache, write_cache};
    use tempfile::tempdir;

    fn sample_payload(title: &str, tts_audio_path: &Path) -> SaveSessionPayload {
        SaveSessionPayload {
            source_title: title.to_string(),
            source_text: "Birleşmiş Milletler konuşması".to_string(),
            language: "tr".to_string(),
            speed: "normal".to_string(),
            tone: "formal".to_string(),
            engine_used: "gemini".to_string(),
            tts_audio_path: tts_audio_path.to_string_lossy().to_string(),
            clean_wav_base64: BASE64_STANDARD.encode(b"CLEAN_WAV_DATA"),
            mix_wav_base64: BASE64_STANDARD.encode(b"MIX_WAV_DATA_V1"),
            original_gain: 0.3,
            translation_gain: 0.8,
            sync_offset_ms: 0,
            normalize: true,
            stereo_split: false,
            duration_sec: 12.5,
        }
    }

    #[test]
    fn turkish_slug_sanitization() {
        assert_eq!(
            sanitize_folder_slug("İklim Değişikliği & Çevre Özeti: Şehir Üssü!"),
            "iklim-degisikligi-cevre-ozeti-sehir-ussu"
        );
        assert_eq!(sanitize_folder_slug("ÇĞİIÖŞÜ çğıöşü"), "cgiiosu-cgiosu");
        assert_eq!(sanitize_folder_slug("   ---!!!---   "), "oturum");
        let long_title = "a".repeat(60);
        assert_eq!(sanitize_folder_slug(&long_title).len(), 48);
    }

    #[test]
    fn attempt_numbering_increments_without_overwriting() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();

        let (n1, f1, p1) = next_attempt_folder(&sessions_dir, "bm-konusma");
        assert_eq!(n1, 1);
        assert_eq!(f1, "bm-konusma_deneme-01");
        fs::create_dir_all(&p1).unwrap();

        let (n2, f2, p2) = next_attempt_folder(&sessions_dir, "bm-konusma");
        assert_eq!(n2, 2);
        assert_eq!(f2, "bm-konusma_deneme-02");
        assert_ne!(p1, p2);
    }

    #[test]
    fn save_session_is_independent_of_cache_and_supports_mix_update() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");

        let cached_tts = write_cache(&cache_dir, "abc123", "mp3", b"ORIGINAL_TTS_MP3").unwrap();

        let s1 = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("NATO Zirvesi", &cached_tts),
        )
        .unwrap();
        assert_eq!(s1.attempt_number, 1);
        assert_eq!(s1.folder_name, "nato-zirvesi_deneme-01");
        assert!(Path::new(&s1.original_audio_path).ends_with("original.mp3"));

        clear_cache(&cache_dir).unwrap();
        assert!(!cached_tts.exists());
        assert_eq!(fs::read(&s1.original_audio_path).unwrap(), b"ORIGINAL_TTS_MP3");
        assert_eq!(fs::read(&s1.clean_audio_path).unwrap(), b"CLEAN_WAV_DATA");
        assert_eq!(fs::read(&s1.mix_audio_path).unwrap(), b"MIX_WAV_DATA_V1");

        let cached_tts_2 = write_cache(&cache_dir, "def456", "wav", b"ORIGINAL_TTS_WAV").unwrap();
        let s2 = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("NATO Zirvesi", &cached_tts_2),
        )
        .unwrap();
        assert_eq!(s2.attempt_number, 2);
        assert_eq!(s2.folder_name, "nato-zirvesi_deneme-02");
        assert!(Path::new(&s2.original_audio_path).ends_with("original.wav"));

        let updated = update_session_mix(
            &sessions_dir,
            UpdateMixPayload {
                session_id: s1.id.clone(),
                mix_wav_base64: BASE64_STANDARD.encode(b"MIX_WAV_DATA_V2"),
                original_gain: 0.45,
                translation_gain: 0.95,
                sync_offset_ms: -120,
                normalize: false,
                stereo_split: true,
            },
        )
        .unwrap();

        assert_eq!(updated.id, s1.id);
        assert_eq!(updated.original_gain, 0.45);
        assert_eq!(updated.translation_gain, 0.95);
        assert_eq!(updated.sync_offset_ms, -120);
        assert!(!updated.normalize);
        assert!(updated.stereo_split);
        assert_eq!(fs::read(&updated.mix_audio_path).unwrap(), b"MIX_WAV_DATA_V2");

        let listed = list_sessions(&sessions_dir).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, s2.id);
        assert_eq!(listed[1].id, s1.id);
        assert_eq!(listed[1].sync_offset_ms, -120);
    }

    #[test]
    fn list_sessions_handles_missing_dir() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");
        let sessions = list_sessions(&missing).unwrap();
        assert!(sessions.is_empty());
    }

    #[test]
    fn save_session_mp3_saves_allowlisted_files_and_rejects_invalid_names() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");

        let cached_tts = write_cache(&cache_dir, "mp3test", "mp3", b"ORIG_MP3").unwrap();
        let session = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("AB Zirvesi", &cached_tts),
        )
        .unwrap();

        let mix_b64 = BASE64_STANDARD.encode(b"\xff\xfb\x90\x00MIX_MP3_PAYLOAD");
        let saved_mix = save_session_mp3(&sessions_dir, &session.id, "mix.mp3", &mix_b64).unwrap();
        assert!(Path::new(&saved_mix).is_absolute());
        assert!(Path::new(&saved_mix).ends_with("mix.mp3"));
        assert_eq!(fs::read(&saved_mix).unwrap(), b"\xff\xfb\x90\x00MIX_MP3_PAYLOAD");

        let clean_b64 = BASE64_STANDARD.encode(b"\xff\xfb\x90\x00CLEAN_MP3_PAYLOAD");
        let saved_clean =
            save_session_mp3(&sessions_dir, &session.id, "clean.mp3", &clean_b64).unwrap();
        assert!(Path::new(&saved_clean).is_absolute());
        assert!(Path::new(&saved_clean).ends_with("clean.mp3"));
        assert_eq!(fs::read(&saved_clean).unwrap(), b"\xff\xfb\x90\x00CLEAN_MP3_PAYLOAD");

        for bad_name in ["../escape.mp3", "original.mp3", "mix.wav", "", "sub/mix.mp3"] {
            let err = save_session_mp3(&sessions_dir, &session.id, bad_name, &mix_b64).unwrap_err();
            assert!(err.contains("Unsupported MP3 file name"));
        }

        let missing_err =
            save_session_mp3(&sessions_dir, "nonexistent-id", "mix.mp3", &mix_b64).unwrap_err();
        assert!(missing_err.contains("Session not found"));
    }

    #[test]
    fn update_session_mix_settings_updates_metadata_without_rewriting_mix_wav() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");

        let cached_tts = write_cache(&cache_dir, "mixmeta", "mp3", b"ORIG_MP3").unwrap();
        let session = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("BM Konuşması", &cached_tts),
        )
        .unwrap();

        let updated = update_session_mix_settings(
            &sessions_dir,
            &session.id,
            0.22,
            1.15,
            85,
            false,
            true,
        )
        .unwrap();

        assert_eq!(updated.id, session.id);
        assert_eq!(updated.original_gain, 0.22);
        assert_eq!(updated.translation_gain, 1.15);
        assert_eq!(updated.sync_offset_ms, 85);
        assert!(!updated.normalize);
        assert!(updated.stereo_split);
        assert_eq!(fs::read(&updated.mix_audio_path).unwrap(), b"MIX_WAV_DATA_V1");

        let listed = list_sessions(&sessions_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].original_gain, 0.22);
        assert_eq!(listed[0].translation_gain, 1.15);
        assert_eq!(listed[0].sync_offset_ms, 85);
        assert!(!listed[0].normalize);
        assert!(listed[0].stereo_split);

        let missing_err =
            update_session_mix_settings(&sessions_dir, "missing-id", 0.3, 0.8, 0, true, false)
                .unwrap_err();
        assert!(missing_err.contains("Session not found"));

        let missing_dir = dir.path().join("no-such-dir");
        let missing_dir_err =
            update_session_mix_settings(&missing_dir, &session.id, 0.3, 0.8, 0, true, false)
                .unwrap_err();
        assert!(missing_dir_err.contains("Session not found"));
    }

    #[test]
    fn trash_session_rejects_missing_empty_and_traversal_ids() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");

        let empty_err = trash_session(&sessions_dir, "   ").unwrap_err();
        assert!(empty_err.contains("cannot be empty"));

        let missing_dir_err = trash_session(&sessions_dir, "nonexistent-id").unwrap_err();
        assert!(missing_dir_err.contains("Session not found"));

        fs::create_dir_all(&sessions_dir).unwrap();
        let missing_err = trash_session(&sessions_dir, "nonexistent-id").unwrap_err();
        assert!(missing_err.contains("Session not found"));

        let traversal_err = trash_session(&sessions_dir, "../outside").unwrap_err();
        assert!(traversal_err.contains("Session not found"));
    }

    #[test]
    fn verify_contained_session_folder_enforces_strict_child_containment() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let child_dir = sessions_dir.join("valid-session_deneme-01");
        let nested_dir = child_dir.join("nested");
        let outside_dir = dir.path().join("outside");

        fs::create_dir_all(&nested_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let canonical_root = fs::canonicalize(&sessions_dir).unwrap();

        let valid = verify_contained_session_folder(&canonical_root, &child_dir).unwrap();
        assert_eq!(valid, fs::canonicalize(&child_dir).unwrap());

        assert!(verify_contained_session_folder(&canonical_root, &sessions_dir).is_err());
        assert!(verify_contained_session_folder(&canonical_root, &outside_dir).is_err());
        assert!(verify_contained_session_folder(&canonical_root, dir.path()).is_err());
        assert!(verify_contained_session_folder(&canonical_root, &nested_dir).is_err());
    }

    #[test]
    fn trash_session_with_moves_matching_session_and_returns_remaining() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        let mock_bin = dir.path().join("mock_recycle_bin");
        fs::create_dir_all(&mock_bin).unwrap();

        let tts_a = write_cache(&cache_dir, "trash-a", "mp3", b"ORIG_A").unwrap();
        let tts_b = write_cache(&cache_dir, "trash-b", "mp3", b"ORIG_B").unwrap();
        let s1 = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Birinci Oturum", &tts_a),
        )
        .unwrap();
        let s2 = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Ikinci Oturum", &tts_b),
        )
        .unwrap();

        let mut trashed_paths = Vec::new();
        let remaining = trash_session_with(&sessions_dir, &s1.id, |folder_path| {
            trashed_paths.push(folder_path.to_path_buf());
            let name = folder_path
                .file_name()
                .ok_or_else(|| "Missing folder name".to_string())?;
            fs::rename(folder_path, mock_bin.join(name))
                .map_err(|e| format!("Mock move failed: {e}"))
        })
        .unwrap();

        assert_eq!(trashed_paths.len(), 1);
        assert!(trashed_paths[0].starts_with(fs::canonicalize(&sessions_dir).unwrap()));
        assert!(!Path::new(&s1.folder_path).exists());
        assert!(mock_bin.join(&s1.folder_name).is_dir());
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, s2.id);
    }

    #[test]
    fn save_session_rejects_tts_audio_outside_cache_dir() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&cache_dir).unwrap();

        let outside_file = dir.path().join("secret.wav");
        fs::write(&outside_file, b"OUTSIDE_HOST_FILE").unwrap();

        let direct_err = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Escape Attempt", &outside_file),
        )
        .unwrap_err();
        assert!(direct_err.contains("önbelleğindeki"));

        let traversal_path = cache_dir.join("..").join("secret.wav");
        let traversal_err = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Traversal Attempt", &traversal_path),
        )
        .unwrap_err();
        assert!(traversal_err.contains("önbelleğindeki"));
    }
}
