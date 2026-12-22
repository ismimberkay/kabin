use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::{DateTime, Local};
use serde::Deserialize;
use uuid::Uuid;

use crate::models::{SaveSessionPayload, SessionMetadata, UpdateMixPayload};
use crate::storage::{
    atomic_write, reject_unc_and_device_paths, reject_unc_or_device_canonical,
    strip_windows_verbatim_prefix,
};

const MAX_SESSION_AUDIO_BYTES: usize = 150 * 1024 * 1024;
const MAX_BASE64_AUDIO_LEN: usize = (MAX_SESSION_AUDIO_BYTES / 3 + 2) * 4;
const MAX_ATTEMPT_RESERVE_RETRIES: u32 = 10_000;
const MAX_SOURCE_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_SESSION_METADATA_BYTES: u64 = 4 * 1024 * 1024;
const INVALID_AUDIO_PATH_ERROR: &str = "Geçersiz ses yolu: izin verilmeyen dosya.";
const SENSITIVE_RELATIVE_DIRS: &[&str] = &[".ssh", ".aws", ".gnupg", ".kube", ".docker", ".git"];

fn reject_hidden_or_sensitive_relative_segments(rel: &Path) -> Result<(), String> {
    for comp in rel.components() {
        if let std::path::Component::Normal(os_str) = comp {
            let seg = os_str.to_string_lossy();
            let lower = seg.to_ascii_lowercase();
            if SENSITIVE_RELATIVE_DIRS.contains(&lower.as_str()) || seg.starts_with('.') {
                return Err(INVALID_AUDIO_PATH_ERROR.to_string());
            }
        }
    }
    Ok(())
}

fn is_contained_in_dir(canonical_file: &Path, dir: &Path) -> bool {
    let Ok(canonical_dir) = fs::canonicalize(dir) else {
        return false;
    };
    if reject_unc_or_device_canonical(&canonical_dir).is_err() {
        return false;
    }
    if canonical_file.starts_with(&canonical_dir) && canonical_file != canonical_dir {
        if let Ok(rel) = canonical_file.strip_prefix(&canonical_dir) {
            return reject_hidden_or_sensitive_relative_segments(rel).is_ok();
        }
    }
    false
}

fn sessions_lock() -> &'static Mutex<()> {
    static SESSIONS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    SESSIONS_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Deserialize)]
struct SessionIdProbe {
    id: String,
}

fn is_allowed_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "wav" | "mp3" | "ogg" | "m4a" | "flac"
            )
        })
        .unwrap_or(false)
}

fn stream_copy_bounded(src: &mut File, dst_path: &Path, max_bytes: u64) -> Result<(), String> {
    let mut out = File::create(dst_path).map_err(|e| {
        format!(
            "Failed to create destination audio file {}: {e}",
            dst_path.display()
        )
    })?;
    let mut limited = src.take(max_bytes.saturating_add(1));
    let copied = io::copy(&mut limited, &mut out).map_err(|e| {
        let _ = fs::remove_file(dst_path);
        format!(
            "Failed to copy original audio to {}: {e}",
            dst_path.display()
        )
    })?;
    if copied > max_bytes {
        let _ = fs::remove_file(dst_path);
        return Err("Kaynak ses dosyası 150 MB güvenlik sınırını aşıyor.".to_string());
    }
    if copied == 0 {
        let _ = fs::remove_file(dst_path);
        return Err("Kaynak ses dosyası boş.".to_string());
    }
    out.sync_all().map_err(|e| {
        let _ = fs::remove_file(dst_path);
        format!(
            "Failed to flush destination audio file {}: {e}",
            dst_path.display()
        )
    })
}

pub fn sanitize_folder_slug(title: &str) -> String {
    let mut result = String::new();
    let mut prev_dash = false;

    for ch in title.chars() {
        if matches!(ch, '\u{0300}'..='\u{036f}') {
            continue;
        }

        let mapped = match ch {
            'â' | 'Â' => Some('a'),
            'ç' | 'Ç' => Some('c'),
            'ğ' | 'Ğ' => Some('g'),
            'ı' | 'İ' | 'I' | 'î' | 'Î' => Some('i'),
            'ö' | 'Ö' => Some('o'),
            'ş' | 'Ş' => Some('s'),
            'ü' | 'Ü' | 'û' | 'Û' => Some('u'),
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

fn max_existing_attempt(sessions_dir: &Path, slug: &str) -> u32 {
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

    max_attempt
}

pub fn next_attempt_folder(sessions_dir: &Path, slug: &str) -> (u32, String, PathBuf) {
    let start = max_existing_attempt(sessions_dir, slug).saturating_add(1);
    for offset in 0..MAX_ATTEMPT_RESERVE_RETRIES {
        let Some(attempt) = start.checked_add(offset) else {
            break;
        };
        let folder_name = format!("{slug}_deneme-{attempt:02}");
        let full_path = sessions_dir.join(&folder_name);
        if !full_path.exists() {
            return (attempt, folder_name, full_path);
        }
    }
    let fallback_name = format!("{slug}_deneme-{}", Uuid::new_v4());
    let fallback_path = sessions_dir.join(&fallback_name);
    (start, fallback_name, fallback_path)
}

pub fn reserve_attempt_folder(
    sessions_dir: &Path,
    slug: &str,
) -> Result<(u32, String, PathBuf), String> {
    let start = max_existing_attempt(sessions_dir, slug)
        .checked_add(1)
        .ok_or_else(|| {
            "Attempt counter overflowed while reserving session directory.".to_string()
        })?;

    for offset in 0..MAX_ATTEMPT_RESERVE_RETRIES {
        let Some(attempt) = start.checked_add(offset) else {
            break;
        };
        let folder_name = format!("{slug}_deneme-{attempt:02}");
        let candidate = sessions_dir.join(&folder_name);
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok((attempt, folder_name, candidate)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(format!(
                    "Failed to create session directory {}: {e}",
                    candidate.display()
                ));
            }
        }
    }

    Err("Failed to reserve unique session directory after too many collisions.".to_string())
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
    let trimmed = raw.trim();
    if trimmed.len() > MAX_BASE64_AUDIO_LEN {
        return Err("Ses verisi 150 MB güvenlik sınırını aşıyor.".to_string());
    }
    let decoded = BASE64_STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Failed to decode base64 audio: {e}"))?;
    if decoded.len() > MAX_SESSION_AUDIO_BYTES {
        return Err("Ses verisi 150 MB güvenlik sınırını aşıyor.".to_string());
    }
    Ok(decoded)
}

fn validate_finite_mix_gains(original_gain: f32, translation_gain: f32) -> Result<(), String> {
    if !original_gain.is_finite() || !translation_gain.is_finite() {
        return Err("Geçersiz ses seviyesi değeri (sonlu bir sayı olmalıdır).".to_string());
    }
    Ok(())
}

fn validate_session_floats(payload: &SaveSessionPayload) -> Result<(), String> {
    validate_finite_mix_gains(payload.original_gain, payload.translation_gain)?;
    if !payload.duration_sec.is_finite() {
        return Err("Geçersiz süre değeri (sonlu bir sayı olmalıdır).".to_string());
    }
    if let Some(ref peek) = payload.peek_stats {
        if !peek.total_peek_duration_sec.is_finite()
            || peek
                .last_peek_at_sec
                .map(|v| !v.is_finite())
                .unwrap_or(false)
        {
            return Err("Geçersiz metin önizleme süresi değeri.".to_string());
        }
    }
    if let Some(ref chunks) = payload.chunks {
        for chunk in chunks {
            if !chunk.weight.is_finite()
                || chunk.start_sec.map(|v| !v.is_finite()).unwrap_or(false)
                || chunk.duration_sec.map(|v| !v.is_finite()).unwrap_or(false)
                || chunk
                    .speech_start_sec
                    .map(|v| !v.is_finite())
                    .unwrap_or(false)
                || chunk
                    .speech_end_sec
                    .map(|v| !v.is_finite())
                    .unwrap_or(false)
            {
                return Err("Geçersiz zamanlama verisi (sonlu bir sayı olmalıdır).".to_string());
            }
            if let Some(ref timings) = chunk.word_timings {
                for wt in timings {
                    if !wt.start_sec.is_finite() || !wt.end_sec.is_finite() {
                        return Err(
                            "Geçersiz kelime zamanlaması (sonlu bir sayı olmalıdır).".to_string()
                        );
                    }
                }
            }
        }
    }
    Ok(())
}

fn read_session_json_bounded(canonical_folder: &Path) -> Option<String> {
    let meta_path = canonical_folder.join("session.json");
    let meta = fs::symlink_metadata(&meta_path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let canonical_meta = fs::canonicalize(&meta_path).ok()?;
    if reject_unc_or_device_canonical(&canonical_meta).is_err() {
        return None;
    }
    if canonical_meta.parent() != Some(canonical_folder) {
        return None;
    }
    let bytes = crate::docx_reader::read_file_bounded(
        &canonical_meta,
        MAX_SESSION_METADATA_BYTES,
        "Oturum meta dosyası 4 MB güvenlik sınırını aşıyor.",
    )
    .ok()?;
    String::from_utf8(bytes).ok()
}

pub fn save_session(
    sessions_dir: &Path,
    cache_dir: &Path,
    payload: SaveSessionPayload,
) -> Result<SessionMetadata, String> {
    save_session_with_auth(sessions_dir, cache_dir, payload, |_| true)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalAudioAuth {
    Denied,
    UserPicked,
    ArchivedOriginal,
}

impl From<bool> for ExternalAudioAuth {
    fn from(allowed: bool) -> Self {
        if allowed {
            Self::UserPicked
        } else {
            Self::Denied
        }
    }
}

pub fn save_session_with_auth<F, A>(
    sessions_dir: &Path,
    cache_dir: &Path,
    payload: SaveSessionPayload,
    external_auth: F,
) -> Result<SessionMetadata, String>
where
    F: Fn(&Path) -> A,
    A: Into<ExternalAudioAuth>,
{
    validate_session_floats(&payload)?;
    if payload.source_text.len() > MAX_SOURCE_TEXT_BYTES {
        return Err("Kaynak metin 2 MB güvenlik sınırını aşıyor.".to_string());
    }

    fs::create_dir_all(sessions_dir).map_err(|e| {
        format!(
            "Failed to create sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let raw_tts_path = Path::new(&payload.tts_audio_path);
    if reject_unc_and_device_paths(raw_tts_path).is_err() {
        return Err(INVALID_AUDIO_PATH_ERROR.to_string());
    }

    let (tts_src, mut src_file) = if payload.engine_used == "external" {
        let Ok(canonical) = fs::canonicalize(raw_tts_path) else {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        };
        if reject_unc_or_device_canonical(&canonical).is_err() {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        }
        let verified = if is_contained_in_dir(&canonical, sessions_dir) {
            if !canonical.is_file() {
                return Err(INVALID_AUDIO_PATH_ERROR.to_string());
            }
            canonical
        } else {
            match external_auth(&canonical).into() {
                ExternalAudioAuth::Denied => {
                    return Err(INVALID_AUDIO_PATH_ERROR.to_string());
                }
                ExternalAudioAuth::ArchivedOriginal => {
                    reject_unc_or_device_canonical(&canonical)
                        .map_err(|_| INVALID_AUDIO_PATH_ERROR.to_string())?;
                    let Ok(raw_meta) = fs::symlink_metadata(raw_tts_path) else {
                        return Err(INVALID_AUDIO_PATH_ERROR.to_string());
                    };
                    let stripped = strip_windows_verbatim_prefix(&canonical);
                    let Ok(canon_meta) = fs::symlink_metadata(&stripped) else {
                        return Err(INVALID_AUDIO_PATH_ERROR.to_string());
                    };
                    let file_name_ok = stripped
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| !n.starts_with('.'))
                        .unwrap_or(false);
                    if raw_meta.file_type().is_symlink()
                        || canon_meta.file_type().is_symlink()
                        || !canon_meta.is_file()
                        || !canonical.is_file()
                        || !file_name_ok
                        || !is_allowed_audio_extension(&canonical)
                    {
                        return Err(INVALID_AUDIO_PATH_ERROR.to_string());
                    }
                    canonical
                }
                ExternalAudioAuth::UserPicked => {
                    let stripped = strip_windows_verbatim_prefix(&canonical);
                    crate::docx_reader::validate_user_readable_file_path(&stripped)
                        .map_err(|_| INVALID_AUDIO_PATH_ERROR.to_string())?
                }
            }
        };
        if !is_allowed_audio_extension(&verified) {
            return Err(
                "Geçersiz harici ses biçimi: yalnızca .wav, .mp3, .ogg, .m4a ve .flac kaydedilebilir."
                    .to_string(),
            );
        }
        let file = File::open(&verified)
            .map_err(|e| format!("Harici ses dosyası açılamadı ({}): {e}", verified.display()))?;
        let meta = file.metadata().map_err(|e| {
            format!(
                "Harici ses dosyası doğrulanamadı ({}): {e}",
                verified.display()
            )
        })?;
        if !meta.is_file() {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        }
        if meta.len() > MAX_SESSION_AUDIO_BYTES as u64 {
            return Err("Harici ses dosyası 150 MB güvenlik sınırını aşıyor.".to_string());
        }
        (verified, file)
    } else {
        let Ok(canonical_cache_dir) = fs::canonicalize(cache_dir) else {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        };
        if reject_unc_or_device_canonical(&canonical_cache_dir).is_err() {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        }
        let Ok(resolved) = fs::canonicalize(Path::new(&payload.tts_audio_path)) else {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        };
        if reject_unc_or_device_canonical(&resolved).is_err()
            || !resolved.starts_with(&canonical_cache_dir)
            || resolved == canonical_cache_dir
            || !resolved.is_file()
        {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        }
        let Ok(rel) = resolved.strip_prefix(&canonical_cache_dir) else {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        };
        reject_hidden_or_sensitive_relative_segments(rel)?;
        if !is_allowed_audio_extension(&resolved) {
            return Err(
                "Geçersiz TTS ses biçimi: yalnızca ses dosyaları (.wav, .mp3, .ogg, .m4a, .flac) kaydedilebilir."
                    .to_string(),
            );
        }
        let file = File::open(&resolved).map_err(|e| {
            format!(
                "Önbellekteki TTS ses dosyası açılamadı ({}): {e}",
                resolved.display()
            )
        })?;
        let meta = file.metadata().map_err(|e| {
            format!(
                "Önbellekteki TTS ses dosyası doğrulanamadı ({}): {e}",
                resolved.display()
            )
        })?;
        if !meta.is_file() {
            return Err(INVALID_AUDIO_PATH_ERROR.to_string());
        }
        if meta.len() > MAX_SESSION_AUDIO_BYTES as u64 {
            return Err("TTS ses dosyası 150 MB güvenlik sınırını aşıyor.".to_string());
        }
        (resolved, file)
    };

    let clean_bytes = decode_base64_audio(&payload.clean_wav_base64)?;
    if clean_bytes.is_empty() {
        return Err("Temiz kayıt ses verisi boş olamaz.".to_string());
    }
    let mix_bytes = decode_base64_audio(&payload.mix_wav_base64)?;
    if mix_bytes.is_empty() {
        return Err("Miks ses verisi boş olamaz.".to_string());
    }

    let slug = sanitize_folder_slug(&payload.source_title);
    let (attempt_number, folder_name, folder_path) = reserve_attempt_folder(sessions_dir, &slug)?;

    let result = (|| -> Result<SessionMetadata, String> {
        let ext = tts_src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .filter(|e| !e.is_empty())
            .unwrap_or_else(|| "wav".to_string());

        let original_audio_path = folder_path.join(format!("original.{ext}"));
        stream_copy_bounded(
            &mut src_file,
            &original_audio_path,
            MAX_SESSION_AUDIO_BYTES as u64,
        )?;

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
            peek_stats: payload.peek_stats,
            voice: payload.voice,
            chunks: payload.chunks,
        };

        let json_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize session metadata: {e}"))?;
        if json_bytes.len() as u64 > MAX_SESSION_METADATA_BYTES {
            return Err("Oturum meta dosyası 4 MB güvenlik sınırını aşıyor.".to_string());
        }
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
    validate_finite_mix_gains(payload.original_gain, payload.translation_gain)?;
    let mix_bytes = decode_base64_audio(&payload.mix_wav_base64)?;
    if mix_bytes.is_empty() {
        return Err("Miks ses verisi boş olamaz.".to_string());
    }

    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());

    if !sessions_dir.exists() {
        return Err(format!("Session not found: {}", payload.session_id));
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
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        let Some(content) = read_session_json_bounded(&canonical_folder) else {
            continue;
        };
        let Ok(probe) = serde_json::from_str::<SessionIdProbe>(&content) else {
            continue;
        };
        if probe.id != payload.session_id {
            continue;
        }
        let Ok(mut metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };

        let clean_folder = strip_windows_verbatim_prefix(&canonical_folder);
        let mix_path = clean_folder.join("mix.wav");
        let backup_path = clean_folder.join(format!(".mix.wav.{}.bak", Uuid::new_v4()));
        let had_existing_mix = match fs::symlink_metadata(&mix_path) {
            Ok(meta)
                if !meta.file_type().is_symlink()
                    && meta.is_file()
                    && meta.len() <= MAX_SESSION_AUDIO_BYTES as u64 =>
            {
                fs::copy(&mix_path, &backup_path).map_err(|e| {
                    let _ = fs::remove_file(&backup_path);
                    format!(
                        "Failed to back up existing mix audio {}: {e}",
                        mix_path.display()
                    )
                })?;
                true
            }
            _ => false,
        };

        if let Err(err) = atomic_write(&mix_path, &mix_bytes) {
            if had_existing_mix {
                let _ = fs::remove_file(&backup_path);
            }
            return Err(err);
        }

        metadata.mix_audio_path = mix_path.to_string_lossy().to_string();
        metadata.original_gain = payload.original_gain;
        metadata.translation_gain = payload.translation_gain;
        metadata.sync_offset_ms = payload.sync_offset_ms;
        metadata.normalize = payload.normalize;
        metadata.stereo_split = payload.stereo_split;
        normalize_session_paths(&mut metadata, &clean_folder);

        let write_meta_result = (|| -> Result<(), String> {
            let json_bytes = serde_json::to_vec_pretty(&metadata)
                .map_err(|e| format!("Failed to serialize updated session metadata: {e}"))?;
            if json_bytes.len() as u64 > MAX_SESSION_METADATA_BYTES {
                return Err("Oturum meta dosyası 4 MB güvenlik sınırını aşıyor.".to_string());
            }
            let canonical_meta_path = clean_folder.join("session.json");
            atomic_write(&canonical_meta_path, &json_bytes)
        })();

        if let Err(err) = write_meta_result {
            if had_existing_mix {
                if fs::rename(&backup_path, &mix_path).is_err() {
                    if let Ok(prev_bytes) = fs::read(&backup_path) {
                        let _ = atomic_write(&mix_path, &prev_bytes);
                    }
                    let _ = fs::remove_file(&backup_path);
                }
            } else {
                let _ = fs::remove_file(&mix_path);
            }
            return Err(err);
        }

        if had_existing_mix {
            let _ = fs::remove_file(&backup_path);
        }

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
    validate_finite_mix_gains(original_gain, translation_gain)?;
    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());

    if !sessions_dir.exists() {
        return Err(format!("Session not found: {session_id}"));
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
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        let Some(content) = read_session_json_bounded(&canonical_folder) else {
            continue;
        };
        let Ok(probe) = serde_json::from_str::<SessionIdProbe>(&content) else {
            continue;
        };
        if probe.id != session_id {
            continue;
        }
        let Ok(mut metadata) = serde_json::from_str::<SessionMetadata>(&content) else {
            continue;
        };

        let clean_folder = strip_windows_verbatim_prefix(&canonical_folder);
        metadata.original_gain = original_gain;
        metadata.translation_gain = translation_gain;
        metadata.sync_offset_ms = sync_offset_ms;
        metadata.normalize = normalize;
        metadata.stereo_split = stereo_split;
        normalize_session_paths(&mut metadata, &clean_folder);

        let json_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize updated session metadata: {e}"))?;
        if json_bytes.len() as u64 > MAX_SESSION_METADATA_BYTES {
            return Err("Oturum meta dosyası 4 MB güvenlik sınırını aşıyor.".to_string());
        }
        let canonical_meta_path = clean_folder.join("session.json");
        atomic_write(&canonical_meta_path, &json_bytes)?;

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

    let mp3_bytes = decode_base64_audio(mp3_base64)?;
    if mp3_bytes.is_empty() {
        return Err("MP3 audio data is empty".to_string());
    }

    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());

    if !sessions_dir.exists() {
        return Err(format!("Session not found: {session_id}"));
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
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        let Some(content) = read_session_json_bounded(&canonical_folder) else {
            continue;
        };
        let Ok(probe) = serde_json::from_str::<SessionIdProbe>(&content) else {
            continue;
        };
        if probe.id != session_id {
            continue;
        }

        let target_path = strip_windows_verbatim_prefix(&canonical_folder).join(file_name);
        atomic_write(&target_path, &mp3_bytes)?;
        return Ok(target_path.to_string_lossy().to_string());
    }

    Err(format!("Session not found: {session_id}"))
}

fn is_verified_contained_audio(canon_folder: &Path, candidate: &Path) -> bool {
    if !is_allowed_audio_extension(candidate) {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(candidate) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return false;
    }
    let Ok(canon_candidate) = fs::canonicalize(candidate) else {
        return false;
    };
    if reject_unc_or_device_canonical(&canon_candidate).is_err() {
        return false;
    }
    canon_candidate.starts_with(canon_folder) && canon_candidate != canon_folder
}

fn rederive_audio_path(folder_path: &Path, stored_path: &str, fallbacks: &[&str]) -> String {
    let Ok(canon_folder) = fs::canonicalize(folder_path) else {
        return String::new();
    };
    if reject_unc_or_device_canonical(&canon_folder).is_err() {
        return String::new();
    }

    let stored = Path::new(stored_path);
    if let Some(file_name) = stored.file_name() {
        let candidate = folder_path.join(file_name);
        if is_verified_contained_audio(&canon_folder, &candidate) {
            return candidate.to_string_lossy().to_string();
        }
    }
    for name in fallbacks {
        let candidate = folder_path.join(name);
        if is_verified_contained_audio(&canon_folder, &candidate) {
            return candidate.to_string_lossy().to_string();
        }
    }
    if reject_unc_and_device_paths(stored).is_ok()
        && is_verified_contained_audio(&canon_folder, stored)
    {
        return stored_path.to_string();
    }
    String::new()
}

fn normalize_session_paths(metadata: &mut SessionMetadata, folder_path: &Path) {
    metadata.folder_path = folder_path.to_string_lossy().to_string();
    if let Some(dir_name) = folder_path.file_name().and_then(|n| n.to_str()) {
        metadata.folder_name = dir_name.to_string();
    }
    metadata.original_audio_path = rederive_audio_path(
        folder_path,
        &metadata.original_audio_path,
        &[
            "original.wav",
            "original.mp3",
            "original.ogg",
            "original.m4a",
            "original.flac",
        ],
    );
    metadata.clean_audio_path =
        rederive_audio_path(folder_path, &metadata.clean_audio_path, &["clean.wav"]);
    metadata.mix_audio_path =
        rederive_audio_path(folder_path, &metadata.mix_audio_path, &["mix.wav"]);
}

fn list_sessions_unlocked(sessions_dir: &Path) -> Result<Vec<SessionMetadata>, String> {
    if !sessions_dir.exists() {
        return Ok(Vec::new());
    }

    let canonical_sessions_dir = fs::canonicalize(sessions_dir).map_err(|e| {
        format!(
            "Failed to resolve sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let entries = fs::read_dir(sessions_dir).map_err(|e| {
        format!(
            "Failed to read sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;

    let mut sessions = Vec::new();
    for entry in entries.flatten() {
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) = verify_contained_session_folder(&canonical_sessions_dir, &path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        if let Some(content) = read_session_json_bounded(&canonical_folder) {
            if let Ok(mut metadata) = serde_json::from_str::<SessionMetadata>(&content) {
                normalize_session_paths(&mut metadata, &path);
                let parsed_ts = DateTime::parse_from_rfc3339(&metadata.created_at).ok();
                sessions.push((parsed_ts, metadata));
            }
        }
    }

    sessions.sort_by(|(ta, a), (tb, b)| {
        let time_ord = match (ta, tb) {
            (Some(da), Some(db)) => db.cmp(da),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => b.created_at.cmp(&a.created_at),
        };
        time_ord
            .then_with(|| b.attempt_number.cmp(&a.attempt_number))
            .then_with(|| b.folder_name.cmp(&a.folder_name))
    });

    Ok(sessions.into_iter().map(|(_, m)| m).collect())
}

pub fn list_sessions(sessions_dir: &Path) -> Result<Vec<SessionMetadata>, String> {
    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());
    list_sessions_unlocked(sessions_dir)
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
    reject_unc_or_device_canonical(&canonical_folder)?;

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

    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());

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
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        let Some(content) = read_session_json_bounded(&canonical_folder) else {
            continue;
        };
        let Ok(probe) = serde_json::from_str::<SessionIdProbe>(&content) else {
            continue;
        };
        if probe.id != trimmed_id {
            continue;
        }

        trash_fn(&canonical_folder)?;
        return list_sessions_unlocked(sessions_dir);
    }

    Err(format!("Session not found: {trimmed_id}"))
}

pub fn trash_session(
    sessions_dir: &Path,
    session_id: &str,
) -> Result<Vec<SessionMetadata>, String> {
    trash_session_with(sessions_dir, session_id, |folder_path| {
        let clean_path = strip_windows_verbatim_prefix(folder_path);
        trash::delete(&clean_path)
            .map_err(|e| format!("Failed to move session to Recycle Bin: {e}"))
    })
}

pub fn trash_all_sessions_with<F>(
    sessions_dir: &Path,
    mut trash_fn: F,
) -> Result<Vec<SessionMetadata>, String>
where
    F: FnMut(&Path) -> Result<(), String>,
{
    let _guard = sessions_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !sessions_dir.exists() {
        return Ok(Vec::new());
    }
    let canonical_sessions_dir = fs::canonicalize(sessions_dir).map_err(|e| {
        format!(
            "Failed to resolve sessions directory {}: {e}",
            sessions_dir.display()
        )
    })?;
    reject_unc_or_device_canonical(&canonical_sessions_dir)?;

    let entries = fs::read_dir(&canonical_sessions_dir)
        .map_err(|e| format!("Failed to read sessions directory: {e}"))?;
    let mut folders_to_trash = Vec::new();
    for entry in entries.flatten() {
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let Ok(canonical_folder) =
            verify_contained_session_folder(&canonical_sessions_dir, &folder_path)
        else {
            continue;
        };
        if !canonical_folder.is_dir() {
            continue;
        }
        let Some(content) = read_session_json_bounded(&canonical_folder) else {
            continue;
        };
        let Ok(probe) = serde_json::from_str::<SessionIdProbe>(&content) else {
            continue;
        };
        if probe.id.trim().is_empty() {
            continue;
        }
        folders_to_trash.push(canonical_folder);
    }

    for folder in folders_to_trash {
        trash_fn(&folder)?;
    }

    list_sessions_unlocked(sessions_dir)
}

pub fn trash_all_sessions(sessions_dir: &Path) -> Result<Vec<SessionMetadata>, String> {
    trash_all_sessions_with(sessions_dir, |folder_path| {
        let clean_path = strip_windows_verbatim_prefix(folder_path);
        trash::delete(&clean_path)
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
            peek_stats: None,
            voice: None,
            chunks: None,
        }
    }

    #[test]
    fn turkish_slug_sanitization() {
        assert_eq!(
            sanitize_folder_slug("İklim Değişikliği & Çevre Özeti: Şehir Üssü!"),
            "iklim-degisikligi-cevre-ozeti-sehir-ussu"
        );
        assert_eq!(sanitize_folder_slug("ÇĞİIÖŞÜ çğıöşü"), "cgiiosu-cgiosu");
        assert_eq!(
            sanitize_folder_slug("Küresel Yapay Zekâ"),
            "kuresel-yapay-zeka"
        );
        assert_eq!(sanitize_folder_slug("C\u{0327}evre"), "cevre");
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
        assert_eq!(
            fs::read(&s1.original_audio_path).unwrap(),
            b"ORIGINAL_TTS_MP3"
        );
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
        assert_eq!(
            fs::read(&updated.mix_audio_path).unwrap(),
            b"MIX_WAV_DATA_V2"
        );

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
        assert_eq!(
            fs::read(&saved_mix).unwrap(),
            b"\xff\xfb\x90\x00MIX_MP3_PAYLOAD"
        );

        let clean_b64 = BASE64_STANDARD.encode(b"\xff\xfb\x90\x00CLEAN_MP3_PAYLOAD");
        let saved_clean =
            save_session_mp3(&sessions_dir, &session.id, "clean.mp3", &clean_b64).unwrap();
        assert!(Path::new(&saved_clean).is_absolute());
        assert!(Path::new(&saved_clean).ends_with("clean.mp3"));
        assert_eq!(
            fs::read(&saved_clean).unwrap(),
            b"\xff\xfb\x90\x00CLEAN_MP3_PAYLOAD"
        );

        for bad_name in [
            "../escape.mp3",
            "original.mp3",
            "mix.wav",
            "",
            "sub/mix.mp3",
        ] {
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

        let updated =
            update_session_mix_settings(&sessions_dir, &session.id, 0.22, 1.15, 85, false, true)
                .unwrap();

        assert_eq!(updated.id, session.id);
        assert_eq!(updated.original_gain, 0.22);
        assert_eq!(updated.translation_gain, 1.15);
        assert_eq!(updated.sync_offset_ms, 85);
        assert!(!updated.normalize);
        assert!(updated.stereo_split);
        assert_eq!(
            fs::read(&updated.mix_audio_path).unwrap(),
            b"MIX_WAV_DATA_V1"
        );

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
        assert_eq!(direct_err, INVALID_AUDIO_PATH_ERROR);

        let traversal_path = cache_dir.join("..").join("secret.wav");
        let traversal_err = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Traversal Attempt", &traversal_path),
        )
        .unwrap_err();
        assert_eq!(traversal_err, INVALID_AUDIO_PATH_ERROR);
    }

    #[test]
    fn list_sessions_rederives_audio_paths_after_directory_move() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let old_sessions_dir = dir.path().join("old_sessions");
        let new_sessions_dir = dir.path().join("new_sessions");

        let cached_tts = write_cache(&cache_dir, "move-key", "mp3", b"ORIG_MP3").unwrap();
        let saved = save_session(
            &old_sessions_dir,
            &cache_dir,
            sample_payload("Moved Summit", &cached_tts),
        )
        .unwrap();

        fs::create_dir_all(&new_sessions_dir).unwrap();
        let old_folder = old_sessions_dir.join(&saved.folder_name);
        let new_folder = new_sessions_dir.join(&saved.folder_name);
        fs::rename(&old_folder, &new_folder).unwrap();

        let listed = list_sessions(&new_sessions_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(PathBuf::from(&listed[0].folder_path), new_folder);
        assert_eq!(
            PathBuf::from(&listed[0].original_audio_path),
            new_folder.join("original.mp3")
        );
        assert_eq!(
            PathBuf::from(&listed[0].clean_audio_path),
            new_folder.join("clean.wav")
        );
        assert_eq!(
            PathBuf::from(&listed[0].mix_audio_path),
            new_folder.join("mix.wav")
        );
    }

    #[test]
    fn concurrent_save_session_reserves_distinct_attempt_folders_atomically() {
        use std::sync::{Arc, Barrier};

        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        let cached_tts = write_cache(&cache_dir, "race-key", "mp3", b"ORIG_RACE").unwrap();

        let worker_count = 6usize;
        let barrier = Arc::new(Barrier::new(worker_count));
        let mut handles = Vec::with_capacity(worker_count);

        for _ in 0..worker_count {
            let b = Arc::clone(&barrier);
            let s_dir = sessions_dir.clone();
            let c_dir = cache_dir.clone();
            let tts = cached_tts.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                save_session(&s_dir, &c_dir, sample_payload("Race Test", &tts))
            }));
        }

        let mut attempts = Vec::new();
        for h in handles {
            let meta = h.join().unwrap().unwrap();
            attempts.push(meta.attempt_number);
        }
        attempts.sort_unstable();
        assert_eq!(attempts, vec![1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn list_sessions_prefers_local_copied_folder_and_updates_renamed_folder_name() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let old_sessions_dir = dir.path().join("old_sessions");
        let new_sessions_dir = dir.path().join("new_sessions");

        let cached_tts = write_cache(&cache_dir, "copy-key", "mp3", b"ORIG_MP3").unwrap();
        let saved = save_session(
            &old_sessions_dir,
            &cache_dir,
            sample_payload("Copied Summit", &cached_tts),
        )
        .unwrap();

        let old_folder = old_sessions_dir.join(&saved.folder_name);
        let copied_folder = new_sessions_dir.join("renamed-summit_deneme-01");
        fs::create_dir_all(&copied_folder).unwrap();
        for entry in fs::read_dir(&old_folder).unwrap().flatten() {
            fs::copy(entry.path(), copied_folder.join(entry.file_name())).unwrap();
        }

        assert!(old_folder.join("original.mp3").exists());

        let listed = list_sessions(&new_sessions_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].folder_name, "renamed-summit_deneme-01");
        assert_eq!(PathBuf::from(&listed[0].folder_path), copied_folder);
        assert_eq!(
            PathBuf::from(&listed[0].original_audio_path),
            copied_folder.join("original.mp3")
        );
        assert_eq!(
            PathBuf::from(&listed[0].clean_audio_path),
            copied_folder.join("clean.wav")
        );
        assert_eq!(
            PathBuf::from(&listed[0].mix_audio_path),
            copied_folder.join("mix.wav")
        );
    }

    #[test]
    fn save_session_preserves_peek_stats_voice_chunks_and_rejects_empty_audio() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");

        let cached_tts = write_cache(&cache_dir, "meta-key", "wav", b"RIFF_AUDIO").unwrap();
        let mut payload = sample_payload("Meta Summit", &cached_tts);
        payload.peek_stats = Some(crate::models::BoothPeekStats {
            peek_count: 2,
            total_peek_duration_sec: 7.5,
            last_peek_at_sec: Some(42.0),
        });
        payload.voice = Some("en-GB-RyanNeural".to_string());
        payload.chunks = Some(vec![crate::models::TextChunkMeta {
            index: 0,
            text: "Hello".to_string(),
            start_char: 0,
            end_char: 5,
            weight: 1.0,
            start_sec: Some(0.0),
            duration_sec: Some(1.2),
            speech_start_sec: Some(0.1),
            speech_end_sec: Some(1.1),
            word_timings: None,
        }]);

        let saved = save_session(&sessions_dir, &cache_dir, payload).unwrap();
        assert_eq!(saved.voice.as_deref(), Some("en-GB-RyanNeural"));
        assert_eq!(saved.peek_stats.as_ref().unwrap().peek_count, 2);
        assert_eq!(saved.chunks.as_ref().unwrap().len(), 1);

        let listed = list_sessions(&sessions_dir).unwrap();
        assert_eq!(listed[0].voice.as_deref(), Some("en-GB-RyanNeural"));
        assert_eq!(
            listed[0]
                .peek_stats
                .as_ref()
                .unwrap()
                .total_peek_duration_sec,
            7.5
        );
        assert_eq!(listed[0].chunks.as_ref().unwrap().len(), 1);

        let mut empty_clean = sample_payload("Empty Clean", &cached_tts);
        empty_clean.clean_wav_base64 = String::new();
        assert!(save_session(&sessions_dir, &cache_dir, empty_clean).is_err());

        let non_audio_cache = cache_dir.join("bad.timing.json");
        fs::write(&non_audio_cache, b"[]").unwrap();
        assert!(save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Bad Cache Ext", &non_audio_cache)
        )
        .is_err());

        let empty_mix_update = update_session_mix(
            &sessions_dir,
            UpdateMixPayload {
                session_id: saved.id,
                mix_wav_base64: String::new(),
                original_gain: 0.3,
                translation_gain: 0.8,
                sync_offset_ms: 0,
                normalize: true,
                stereo_split: false,
            },
        );
        assert!(empty_mix_update.is_err());
    }

    #[test]
    fn list_sessions_sorts_mixed_offsets_and_unparseable_timestamps_without_panic() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();

        let cases = [
            ("id-a", "a_deneme-01", "2026-01-01T10:00:00+03:00"),
            ("id-b", "b_deneme-01", "2026-01-01T08:00:00+00:00"),
            ("id-c", "c_deneme-01", "2026-01-01T09:00:00"),
            ("id-d", "d_deneme-01", "not-a-date"),
            ("id-e", "e_deneme-01", "2026-01-01T12:00:00+02:00"),
            ("id-f", "f_deneme-01", "2026-01-01T09:30:00-01:00"),
        ];

        for (id, folder_name, created_at) in cases {
            let folder = sessions_dir.join(folder_name);
            fs::create_dir_all(&folder).unwrap();
            let meta = SessionMetadata {
                id: id.to_string(),
                folder_name: folder_name.to_string(),
                folder_path: folder.to_string_lossy().to_string(),
                source_title: folder_name.to_string(),
                attempt_number: 1,
                created_at: created_at.to_string(),
                language: "en-tr".to_string(),
                speed: "intermediate".to_string(),
                tone: "formal".to_string(),
                engine_used: "edge".to_string(),
                source_text: "text".to_string(),
                original_audio_path: String::new(),
                clean_audio_path: String::new(),
                mix_audio_path: String::new(),
                original_gain: 0.3,
                translation_gain: 0.8,
                sync_offset_ms: 0,
                normalize: true,
                stereo_split: false,
                duration_sec: 10.0,
                peek_stats: None,
                voice: None,
                chunks: None,
            };
            fs::write(
                folder.join("session.json"),
                serde_json::to_vec_pretty(&meta).unwrap(),
            )
            .unwrap();
        }

        let listed = list_sessions(&sessions_dir).unwrap();
        let ids: Vec<&str> = listed.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["id-f", "id-e", "id-b", "id-a", "id-d", "id-c"]);
    }

    #[test]
    fn update_mix_and_settings_rederive_paths_after_folder_move() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let old_sessions_dir = dir.path().join("old_sessions");
        let new_sessions_dir = dir.path().join("new_sessions");

        let cached_tts = write_cache(&cache_dir, "mix-move", "mp3", b"ORIG_MP3").unwrap();
        let saved = save_session(
            &old_sessions_dir,
            &cache_dir,
            sample_payload("Moved Mix", &cached_tts),
        )
        .unwrap();

        fs::create_dir_all(&new_sessions_dir).unwrap();
        let moved_folder = new_sessions_dir.join("renamed-mix_deneme-01");
        fs::rename(old_sessions_dir.join(&saved.folder_name), &moved_folder).unwrap();
        let expected_folder =
            strip_windows_verbatim_prefix(&fs::canonicalize(&moved_folder).unwrap());

        let updated_settings =
            update_session_mix_settings(&new_sessions_dir, &saved.id, 0.25, 0.9, 15, true, false)
                .unwrap();
        assert_eq!(updated_settings.folder_name, "renamed-mix_deneme-01");
        assert_eq!(
            PathBuf::from(&updated_settings.folder_path),
            expected_folder
        );
        assert_eq!(
            PathBuf::from(&updated_settings.original_audio_path),
            expected_folder.join("original.mp3")
        );
        assert_eq!(
            PathBuf::from(&updated_settings.clean_audio_path),
            expected_folder.join("clean.wav")
        );
        assert_eq!(
            PathBuf::from(&updated_settings.mix_audio_path),
            expected_folder.join("mix.wav")
        );

        let updated_mix = update_session_mix(
            &new_sessions_dir,
            UpdateMixPayload {
                session_id: saved.id.clone(),
                mix_wav_base64: BASE64_STANDARD.encode(b"UPDATED_MIX_WAV"),
                original_gain: 0.4,
                translation_gain: 0.85,
                sync_offset_ms: -25,
                normalize: false,
                stereo_split: true,
            },
        )
        .unwrap();
        assert_eq!(updated_mix.folder_name, "renamed-mix_deneme-01");
        assert_eq!(PathBuf::from(&updated_mix.folder_path), expected_folder);
        assert_eq!(
            PathBuf::from(&updated_mix.original_audio_path),
            expected_folder.join("original.mp3")
        );
        assert_eq!(
            PathBuf::from(&updated_mix.clean_audio_path),
            expected_folder.join("clean.wav")
        );
        assert_eq!(
            PathBuf::from(&updated_mix.mix_audio_path),
            expected_folder.join("mix.wav")
        );
    }

    #[test]
    fn rederive_audio_path_returns_empty_on_stale_out_of_folder_or_non_audio_paths() {
        let dir = tempdir().unwrap();
        let folder = dir.path().join("session_deneme-01");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let outside_wav = outside.join("external.wav");
        fs::write(&outside_wav, b"RIFF").unwrap();
        fs::write(folder.join("session.json"), b"{}").unwrap();

        assert_eq!(
            rederive_audio_path(&folder, &outside_wav.to_string_lossy(), &["mix.wav"]),
            ""
        );
        assert_eq!(
            rederive_audio_path(
                &folder,
                &folder.join("session.json").to_string_lossy(),
                &["mix.wav"]
            ),
            ""
        );
        assert_eq!(
            rederive_audio_path(&folder, r"\\attacker\share\evil.wav", &["mix.wav"]),
            ""
        );
    }

    #[test]
    fn rejects_non_finite_floats_in_session_and_mix_updates() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        let cached_tts = write_cache(&cache_dir, "float-test", "mp3", b"ORIG_MP3").unwrap();

        let mut nan_gain = sample_payload("NaN Gain", &cached_tts);
        nan_gain.original_gain = f32::NAN;
        assert!(save_session(&sessions_dir, &cache_dir, nan_gain).is_err());

        let mut inf_dur = sample_payload("Inf Dur", &cached_tts);
        inf_dur.duration_sec = f64::INFINITY;
        assert!(save_session(&sessions_dir, &cache_dir, inf_dur).is_err());

        let saved = save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Valid Float", &cached_tts),
        )
        .unwrap();

        assert!(update_session_mix_settings(
            &sessions_dir,
            &saved.id,
            f32::INFINITY,
            0.8,
            0,
            true,
            false
        )
        .is_err());

        assert!(update_session_mix(
            &sessions_dir,
            UpdateMixPayload {
                session_id: saved.id,
                mix_wav_base64: BASE64_STANDARD.encode(b"MIX"),
                original_gain: 0.3,
                translation_gain: f32::NAN,
                sync_offset_ms: 0,
                normalize: true,
                stereo_split: false,
            }
        )
        .is_err());
    }

    #[test]
    fn save_session_with_auth_rejects_unauthorized_external_audio() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&sessions_dir).unwrap();

        let ext_audio = dir.path().join("external.mp3");
        fs::write(&ext_audio, b"ID3EXTERNAL").unwrap();
        let canonical_ext = fs::canonicalize(&ext_audio).unwrap();

        let mut payload = sample_payload("External Speech", &ext_audio);
        payload.engine_used = "external".to_string();

        let denied = save_session_with_auth(&sessions_dir, &cache_dir, payload.clone(), |_| false);
        assert!(denied.is_err());

        let allowed =
            save_session_with_auth(&sessions_dir, &cache_dir, payload, |p| p == canonical_ext);
        assert!(allowed.is_ok());
    }

    #[test]
    fn save_session_with_auth_uniform_error_eliminates_existence_oracle() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir.path().join("sessions");
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&sessions_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let outside_mp3 = outside_dir.join("secret.mp3");
        let dot_mp3 = outside_dir.join(".hidden.mp3");
        let missing_mp3 = outside_dir.join("missing.mp3");
        fs::write(&outside_mp3, b"ID3").unwrap();
        fs::write(&dot_mp3, b"ID3").unwrap();

        let expected = "Geçersiz ses yolu: izin verilmeyen dosya.";

        for probe in [
            missing_mp3.as_path(),
            outside_dir.as_path(),
            dot_mp3.as_path(),
            outside_mp3.as_path(),
        ] {
            let cache_err = save_session(
                &sessions_dir,
                &cache_dir,
                sample_payload("Cache Probe", probe),
            )
            .unwrap_err();
            assert_eq!(cache_err, expected);

            let mut ext_payload = sample_payload("External Probe", probe);
            ext_payload.engine_used = "external".to_string();
            let ext_err = save_session_with_auth(&sessions_dir, &cache_dir, ext_payload, |_| false)
                .unwrap_err();
            assert_eq!(ext_err, expected);
        }
    }

    #[test]
    fn save_session_with_auth_allows_external_retry_inside_linux_local_share_sessions_dir() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let sessions_dir = dir
            .path()
            .join(".local")
            .join("share")
            .join("app.kabin.studio")
            .join("recordings");
        let prev_session = sessions_dir.join("nato_deneme-01");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&prev_session).unwrap();

        let saved_original = prev_session.join("original.mp3");
        let hidden_original = prev_session.join(".secret.mp3");
        fs::write(&saved_original, b"ID3SAVEDRETRY").unwrap();
        fs::write(&hidden_original, b"ID3HIDDEN").unwrap();

        let mut payload = sample_payload("NATO Retry", &saved_original);
        payload.engine_used = "external".to_string();
        let saved = save_session_with_auth(&sessions_dir, &cache_dir, payload, |_| false).unwrap();
        assert_eq!(
            fs::read(&saved.original_audio_path).unwrap(),
            b"ID3SAVEDRETRY"
        );

        let mut hidden_payload = sample_payload("Hidden Retry", &hidden_original);
        hidden_payload.engine_used = "external".to_string();
        assert!(
            save_session_with_auth(&sessions_dir, &cache_dir, hidden_payload, |_| false).is_err()
        );
    }

    #[test]
    fn save_session_with_auth_allows_archived_original_from_dot_local_after_output_dir_change() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let old_sessions_dir = dir
            .path()
            .join(".local")
            .join("share")
            .join("app.kabin.studio")
            .join("recordings");
        let prev_session = old_sessions_dir.join("deneme-01");
        let new_sessions_dir = dir.path().join("custom_output");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&prev_session).unwrap();
        fs::create_dir_all(&new_sessions_dir).unwrap();

        let archived_original = prev_session.join("original.mp3");
        fs::write(&archived_original, b"ID3ARCHIVEDLOCAL").unwrap();
        let canonical_orig = fs::canonicalize(&archived_original).unwrap();

        let mut payload = sample_payload("Archived Retry", &archived_original);
        payload.engine_used = "external".to_string();

        assert!(
            save_session_with_auth(&new_sessions_dir, &cache_dir, payload.clone(), |p| p
                == canonical_orig)
            .is_err()
        );

        let saved = save_session_with_auth(&new_sessions_dir, &cache_dir, payload, |p| {
            if p == canonical_orig {
                ExternalAudioAuth::ArchivedOriginal
            } else {
                ExternalAudioAuth::Denied
            }
        })
        .unwrap();
        assert_eq!(
            fs::read(&saved.original_audio_path).unwrap(),
            b"ID3ARCHIVEDLOCAL"
        );
    }

    #[test]
    fn update_session_mix_and_settings_enforce_metadata_size_guard_and_rollback_mix() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let folder = sessions_dir.join("large-meta_deneme-01");
        fs::create_dir_all(&folder).unwrap();

        let mix_path = folder.join("mix.wav");
        fs::write(&mix_path, b"ORIGINAL_MIX_V1").unwrap();
        fs::write(folder.join("clean.wav"), b"CLEAN").unwrap();
        fs::write(folder.join("original.mp3"), b"ID3").unwrap();

        let word_timings: Vec<crate::models::WordTiming> = (0..55_000)
            .map(|i| crate::models::WordTiming {
                start_sec: i as f64 * 0.1,
                end_sec: i as f64 * 0.1 + 0.05,
                text: "w".to_string(),
            })
            .collect();

        let meta = SessionMetadata {
            id: "oversized-pretty-session".to_string(),
            folder_name: "large-meta_deneme-01".to_string(),
            folder_path: folder.to_string_lossy().to_string(),
            source_title: "Large Meta".to_string(),
            attempt_number: 1,
            created_at: "2026-01-01T10:00:00+00:00".to_string(),
            language: "en-tr".to_string(),
            speed: "intermediate".to_string(),
            tone: "formal".to_string(),
            engine_used: "edge".to_string(),
            source_text: "hello".to_string(),
            original_audio_path: folder.join("original.mp3").to_string_lossy().to_string(),
            clean_audio_path: folder.join("clean.wav").to_string_lossy().to_string(),
            mix_audio_path: mix_path.to_string_lossy().to_string(),
            original_gain: 0.3,
            translation_gain: 0.8,
            sync_offset_ms: 0,
            normalize: true,
            stereo_split: false,
            duration_sec: 10.0,
            peek_stats: None,
            voice: None,
            chunks: Some(vec![crate::models::TextChunkMeta {
                index: 0,
                text: "hello".to_string(),
                start_char: 0,
                end_char: 5,
                weight: 1.0,
                start_sec: Some(0.0),
                duration_sec: Some(10.0),
                speech_start_sec: Some(0.0),
                speech_end_sec: Some(10.0),
                word_timings: Some(word_timings),
            }]),
        };

        let compact_bytes = serde_json::to_vec(&meta).unwrap();
        assert!((compact_bytes.len() as u64) <= MAX_SESSION_METADATA_BYTES);
        let pretty_bytes = serde_json::to_vec_pretty(&meta).unwrap();
        assert!((pretty_bytes.len() as u64) > MAX_SESSION_METADATA_BYTES);

        fs::write(folder.join("session.json"), &compact_bytes).unwrap();

        let mix_err = update_session_mix(
            &sessions_dir,
            UpdateMixPayload {
                session_id: meta.id.clone(),
                mix_wav_base64: BASE64_STANDARD.encode(b"NEW_MIX_SHOULD_ROLLBACK"),
                original_gain: 0.5,
                translation_gain: 0.9,
                sync_offset_ms: 25,
                normalize: false,
                stereo_split: true,
            },
        )
        .unwrap_err();
        assert!(mix_err.contains("4 MB"));
        assert_eq!(fs::read(&mix_path).unwrap(), b"ORIGINAL_MIX_V1");

        let leftover_baks: Vec<_> = fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".bak"))
            .collect();
        assert!(leftover_baks.is_empty());

        let settings_err =
            update_session_mix_settings(&sessions_dir, &meta.id, 0.5, 0.9, 25, false, true)
                .unwrap_err();
        assert!(settings_err.contains("4 MB"));
        assert_eq!(list_sessions(&sessions_dir).unwrap().len(), 1);
    }

    #[test]
    fn trash_all_sessions_removes_only_valid_session_folders() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let cache_dir = dir.path().join("cache");
        fs::create_dir_all(&sessions_dir).unwrap();
        let cached = write_cache(&cache_dir, "k1", "mp3", b"MP3DATA").unwrap();

        save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("Birinci Konuşma", &cached),
        )
        .unwrap();
        save_session(
            &sessions_dir,
            &cache_dir,
            sample_payload("İkinci Konuşma", &cached),
        )
        .unwrap();

        let unrelated = sessions_dir.join("not-a-session");
        fs::create_dir_all(&unrelated).unwrap();
        fs::write(unrelated.join("keep.txt"), b"keep").unwrap();

        assert_eq!(list_sessions(&sessions_dir).unwrap().len(), 2);

        let mut trashed = Vec::new();
        let remaining = trash_all_sessions_with(&sessions_dir, |folder| {
            trashed.push(folder.to_path_buf());
            fs::remove_dir_all(folder).map_err(|e| e.to_string())
        })
        .unwrap();

        assert_eq!(trashed.len(), 2);
        assert!(remaining.is_empty());
        assert!(list_sessions(&sessions_dir).unwrap().is_empty());
        assert!(unrelated.join("keep.txt").exists());
    }
}
