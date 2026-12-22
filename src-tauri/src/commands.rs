use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::docx_reader;
use crate::models::{
    AppSettings, CacheStats, DailyUsageStats, GenerateTitleRequest, PolishTextRequest,
    PolishTextResult, ProviderInfo, SaveSessionPayload, SessionMetadata, SourceDocument,
    TtsRequest, TtsResult, UpdateCheckResult, UpdateMixPayload,
};
use crate::storage::{cache, sessions, settings, usage};
use crate::tts::provider::{
    ProviderRegistry, TtsSynthesisContext, EDGE_PROVIDER_ID, GEMINI_FLASH_DEFAULT_MODEL,
    GEMINI_FLASH_PROVIDER_ID, GEMINI_LITE_PROVIDER_ID,
};
use crate::tts::{self, TtsSynthError};

const TTS_PROGRESS_EVENT: &str = "tts-progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TtsProgressPayload {
    engine: String,
    completed_chunks: usize,
    total_chunks: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMixSettingsPayload {
    pub session_id: String,
    pub original_gain: f32,
    pub translation_gain: f32,
    pub sync_offset_ms: i32,
    pub normalize: bool,
    pub stereo_split: bool,
}

const MAX_AUDIO_FILE_BYTES: u64 = 150 * 1024 * 1024;
const MAX_TTS_TEXT_CHARS: usize = 100_000;
const MAX_POLISH_TEXT_CHARS: usize = 100_000;
const MAX_TONE_CHARS: usize = 200;
const GEMINI_CHUNK_MAX_CHARS: usize = 3_000;
const EDGE_CHUNK_MAX_CHARS: usize = 1_800;
const EDGE_MULTILINGUAL_CHUNK_MAX_CHARS: usize = 650;
const ALLOWED_AI_STUDIO_API_KEY_URL: &str = "https://aistudio.google.com/apikey";
const SOURCE_FILE_READ_TIMEOUT_SECS: u64 = 20;
const MAX_CONCURRENT_PDF_WORKERS: usize = 2;
const ACCESS_DENIED_FILE_ERROR: &str = "Erişim reddedildi: izin verilmeyen dosya yolu.";
const ACCESS_DENIED_DIR_ERROR: &str = "Erişim reddedildi: izin verilmeyen klasör yolu.";
const BLOCKED_MACOS_BUNDLE_EXTENSIONS: &[&str] = &[
    "app",
    "workflow",
    "action",
    "prefpane",
    "bundle",
    "plugin",
    "pkg",
    "mpkg",
    "kext",
    "xpc",
    "framework",
];
const SENSITIVE_RELATIVE_DIRS: &[&str] = &[".ssh", ".aws", ".gnupg", ".kube", ".docker", ".git"];

fn pdf_worker_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static PDF_SEMAPHORE: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    PDF_SEMAPHORE.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_PDF_WORKERS)))
}

fn has_blocked_bundle_extension(path: &Path) -> bool {
    for comp in path.components() {
        if let std::path::Component::Normal(os_str) = comp {
            let trimmed = os_str.to_string_lossy();
            let cleaned = trimmed.trim_end_matches('.');
            if let Some(ext) = Path::new(cleaned).extension().and_then(|e| e.to_str()) {
                if BLOCKED_MACOS_BUNDLE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) {
                    return true;
                }
            }
        }
    }
    false
}

fn reject_hidden_or_sensitive_relative_segments(rel: &Path) -> Result<(), String> {
    for comp in rel.components() {
        if let std::path::Component::Normal(os_str) = comp {
            let seg = os_str.to_string_lossy();
            let lower = seg.to_ascii_lowercase();
            if SENSITIVE_RELATIVE_DIRS.contains(&lower.as_str()) {
                return Err(format!(
                    "Erişim reddedildi: hassas dizin altındaki dosyalar okunamaz: {seg}"
                ));
            }
            if seg.starts_with('.') {
                return Err(format!(
                    "Erişim reddedildi: gizli dosya veya klasörler okunamaz: {seg}"
                ));
            }
        }
    }
    Ok(())
}

fn is_allowed_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "wav" | "mp3" | "ogg" | "m4a" | "flac"
            )
        })
        .unwrap_or(false)
}

fn resolve_app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Uygulama veri klasörü çözümlenemedi: {e}"))
}

fn resolve_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_app_data_dir(app)?.join("tts_cache"))
}

fn resolve_sessions_dir(app: &AppHandle, app_settings: &AppSettings) -> Result<PathBuf, String> {
    if let Some(ref custom) = app_settings.output_dir {
        return settings::validate_output_dir(custom);
    }
    if let Ok(docs) = app.path().document_dir() {
        return Ok(docs.join("Kabin"));
    }
    Ok(resolve_app_data_dir(app)?.join("recordings"))
}

fn edge_voice_for_language(
    request_voice: Option<&str>,
    language: &str,
    app_settings: &AppSettings,
) -> String {
    if let Some(v) = request_voice {
        let trimmed = v.trim();
        if tts::edge::is_valid_edge_voice(trimmed) && !tts::edge::is_deprecated_edge_voice(trimmed)
        {
            return trimmed.to_string();
        }
    }
    let configured = if language.trim().eq_ignore_ascii_case("tr-en") {
        &app_settings.default_edge_voice_tr
    } else {
        &app_settings.default_edge_voice_en
    };
    tts::edge::resolve_edge_voice(configured, language).to_string()
}

fn edge_chunk_max_chars_for_voice(voice: &str) -> usize {
    if tts::edge::is_multilingual_edge_voice(voice) {
        EDGE_MULTILINGUAL_CHUNK_MAX_CHARS
    } else {
        EDGE_CHUNK_MAX_CHARS
    }
}

fn timing_sidecar_path(cache_dir: &Path, key: &str) -> PathBuf {
    cache_dir.join(format!("{key}.timing.json"))
}

fn read_cached_timings(cache_dir: &Path, key: &str) -> Option<Vec<tts::ChunkTiming>> {
    let path = timing_sidecar_path(cache_dir, key);
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_cached_timings(
    cache_dir: &Path,
    key: &str,
    timings: &[tts::ChunkTiming],
) -> Result<(), String> {
    if timings.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_vec(timings)
        .map_err(|e| format!("Zamanlama verisi serileştirilemedi: {e}"))?;
    crate::storage::atomic_write(&timing_sidecar_path(cache_dir, key), &json)
}

fn lookup_cache_with_timings(
    cache_dir: &Path,
    key: &str,
) -> Option<(PathBuf, String, Option<Vec<tts::ChunkTiming>>)> {
    let _cache_guard = cache::cache_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let (path, mime_type) = cache::lookup_cache(cache_dir, key)?;
    let timings = read_cached_timings(cache_dir, key);
    Some((path, mime_type, timings))
}

fn write_cache_with_timings(
    cache_dir: &Path,
    key: &str,
    extension: &str,
    bytes: &[u8],
    timings: &[tts::ChunkTiming],
) -> Result<PathBuf, String> {
    let _cache_guard = cache::cache_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let saved = cache::write_cache(cache_dir, key, extension, bytes)?;
    if let Err(err) = write_cached_timings(cache_dir, key, timings) {
        let _ = std::fs::remove_file(&saved);
        return Err(err);
    }
    Ok(saved)
}

#[allow(clippy::too_many_arguments)]
async fn synthesize_with_edge_cached(
    app: &AppHandle,
    http_client: &reqwest::Client,
    registry: &ProviderRegistry,
    config_dir: &Path,
    cache_dir: &Path,
    request: &TtsRequest,
    mut chunks: Vec<crate::models::TextChunkMeta>,
    voice: &str,
    fallback_notice: Option<String>,
) -> Result<TtsResult, String> {
    let resolved_voice = tts::edge::resolve_edge_voice(voice, &request.language);
    let key = cache::build_cache_key(
        &request.text,
        &request.language,
        &request.speed,
        "default",
        EDGE_PROVIDER_ID,
        resolved_voice,
    );

    let cache_dir_owned = cache_dir.to_path_buf();
    let config_dir_owned = config_dir.to_path_buf();
    let key_clone = key.clone();
    let cached = tokio::task::spawn_blocking(move || {
        let hit = lookup_cache_with_timings(&cache_dir_owned, &key_clone);
        if hit.is_some() {
            usage::record_cache_hit(&config_dir_owned);
        }
        hit
    })
    .await
    .map_err(|e| format!("Önbellek okuma görevi başarısız: {e}"))?;

    if let Some((path, mime_type, timings)) = cached {
        if let Some(timings) = timings {
            tts::apply_chunk_timings(&mut chunks, &timings);
        }
        return Ok(TtsResult {
            cache_key: key,
            audio_path: path.to_string_lossy().to_string(),
            mime_type,
            from_cache: true,
            engine_used: EDGE_PROVIDER_ID.to_string(),
            voice_used: Some(resolved_voice.to_string()),
            fallback_notice,
            chunks,
        });
    }

    let provider = registry
        .get(EDGE_PROVIDER_ID)
        .ok_or_else(|| "Edge TTS sağlayıcısı kayıtlı değil.".to_string())?;

    let emit_progress = |completed_chunks: usize, total_chunks: usize| {
        let _ = app.emit(
            TTS_PROGRESS_EVENT,
            TtsProgressPayload {
                engine: EDGE_PROVIDER_ID.to_string(),
                completed_chunks,
                total_chunks,
            },
        );
    };

    let ctx = TtsSynthesisContext {
        http_client,
        api_key: "",
        model: "",
        voice: resolved_voice,
        language: &request.language,
        speed: &request.speed,
        tone: "default",
        chunks: &chunks,
        on_progress: Some(&emit_progress),
    };

    let audio = provider
        .synthesize(&ctx)
        .await
        .map_err(|e| format!("Edge TTS seslendirme başarısız: {e}"))?;

    let cache_dir_owned = cache_dir.to_path_buf();
    let config_dir_owned = config_dir.to_path_buf();
    let key_clone = key.clone();
    let audio_ext = audio.extension;
    let audio_bytes = audio.bytes;
    let chunk_timings = audio.chunk_timings;
    let chunk_calls = u32::try_from(chunk_timings.len())
        .unwrap_or(u32::MAX)
        .max(1);
    let (saved, chunk_timings) = tokio::task::spawn_blocking(
        move || -> Result<(PathBuf, Vec<tts::ChunkTiming>), String> {
            let saved = write_cache_with_timings(
                &cache_dir_owned,
                &key_clone,
                &audio_ext,
                &audio_bytes,
                &chunk_timings,
            )?;
            usage::record_edge_tts_calls(&config_dir_owned, chunk_calls);
            Ok((saved, chunk_timings))
        },
    )
    .await
    .map_err(|e| format!("Önbellek yazma görevi başarısız: {e}"))??;
    tts::apply_chunk_timings(&mut chunks, &chunk_timings);

    Ok(TtsResult {
        cache_key: key,
        audio_path: saved.to_string_lossy().to_string(),
        mime_type: audio.mime_type,
        from_cache: false,
        engine_used: EDGE_PROVIDER_ID.to_string(),
        voice_used: Some(resolved_voice.to_string()),
        fallback_notice,
        chunks,
    })
}

fn resolve_scoped_binary_path(path: &Path, allowed_roots: &[&Path]) -> Result<PathBuf, String> {
    if crate::storage::reject_unc_and_device_paths(path).is_err()
        || !is_allowed_audio_extension(path)
    {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let Ok(canonical_target) = std::fs::canonicalize(path) else {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical_target).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }

    let mut matched_rel: Option<PathBuf> = None;
    for root in allowed_roots {
        if let Ok(canonical_root) = std::fs::canonicalize(root) {
            if crate::storage::reject_unc_or_device_canonical(&canonical_root).is_ok()
                && canonical_target.starts_with(&canonical_root)
                && canonical_target != canonical_root
            {
                if let Ok(rel) = canonical_target.strip_prefix(&canonical_root) {
                    matched_rel = Some(rel.to_path_buf());
                    break;
                }
            }
        }
    }

    let Some(rel) = matched_rel else {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    };
    if reject_hidden_or_sensitive_relative_segments(&rel).is_err()
        || !canonical_target.is_file()
        || !is_allowed_audio_extension(&canonical_target)
    {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }

    Ok(canonical_target)
}

fn read_external_audio_bytes(
    path: &Path,
    sessions_dir: &Path,
    authorized: &AuthorizedPaths,
) -> Result<Vec<u8>, String> {
    if crate::storage::reject_unc_and_device_paths(path).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let Ok(canonical) = std::fs::canonicalize(path) else {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }

    let verified = if is_contained_in_dir(&canonical, sessions_dir) {
        if !canonical.is_file() {
            return Err(ACCESS_DENIED_FILE_ERROR.to_string());
        }
        canonical
    } else if authorized.is_archived_audio_authorized(&canonical) {
        verify_archived_audio_target(path, &canonical)?;
        canonical
    } else {
        let stripped = crate::storage::strip_windows_verbatim_prefix(&canonical);
        docx_reader::validate_user_readable_file_path(&stripped)?
    };

    if !is_allowed_audio_extension(&verified) {
        return Err(
            "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları okunabilir."
                .to_string(),
        );
    }
    docx_reader::read_file_bounded(
        &verified,
        MAX_AUDIO_FILE_BYTES,
        "Ses dosyası 150 MB güvenlik sınırını aşıyor.",
    )
}

fn resolve_scoped_explorer_dir(path: &Path, allowed_roots: &[&Path]) -> Result<PathBuf, String> {
    if crate::storage::reject_unc_and_device_paths(path).is_err()
        || has_blocked_bundle_extension(path)
    {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }
    let Ok(canonical_target) = std::fs::canonicalize(path) else {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical_target).is_err() {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }

    let mut contained = false;
    for root in allowed_roots {
        if let Ok(canonical_root) = std::fs::canonicalize(root) {
            if crate::storage::reject_unc_or_device_canonical(&canonical_root).is_ok()
                && (canonical_target == canonical_root
                    || canonical_target.starts_with(&canonical_root))
            {
                contained = true;
                break;
            }
        }
    }

    if !contained || has_blocked_bundle_extension(&canonical_target) || !canonical_target.is_dir() {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }

    Ok(canonical_target)
}

#[cfg(target_os = "windows")]
fn format_path_for_opener(path: &Path) -> String {
    crate::storage::strip_windows_verbatim_prefix(path)
        .to_string_lossy()
        .into_owned()
}

#[cfg(not(target_os = "windows"))]
fn format_path_for_opener(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[derive(Default, Clone)]
pub struct AuthorizedPaths {
    files: Arc<Mutex<HashSet<PathBuf>>>,
    dirs: Arc<Mutex<HashSet<PathBuf>>>,
    archived_audio: Arc<Mutex<HashSet<PathBuf>>>,
}

impl AuthorizedPaths {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn authorize_file(&self, canonical_path: PathBuf) {
        let normalized = crate::storage::strip_windows_verbatim_prefix(&canonical_path);
        self.files
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(normalized);
    }

    pub fn is_file_authorized(&self, canonical_path: &Path) -> bool {
        let normalized = crate::storage::strip_windows_verbatim_prefix(canonical_path);
        self.files
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&normalized)
    }

    pub fn authorize_dir(&self, canonical_path: PathBuf) {
        let normalized = crate::storage::strip_windows_verbatim_prefix(&canonical_path);
        self.dirs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(normalized);
    }

    pub fn is_dir_authorized(&self, canonical_path: &Path) -> bool {
        let normalized = crate::storage::strip_windows_verbatim_prefix(canonical_path);
        self.dirs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&normalized)
    }

    pub fn authorize_archived_audio(&self, canonical_path: PathBuf) {
        let normalized = crate::storage::strip_windows_verbatim_prefix(&canonical_path);
        self.archived_audio
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(normalized);
    }

    pub fn is_archived_audio_authorized(&self, canonical_path: &Path) -> bool {
        let normalized = crate::storage::strip_windows_verbatim_prefix(canonical_path);
        self.archived_audio
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&normalized)
    }
}

fn is_contained_in_dir(canonical_file: &Path, dir: &Path) -> bool {
    let Ok(canonical_dir) = std::fs::canonicalize(dir) else {
        return false;
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical_dir).is_err() {
        return false;
    }
    if canonical_file.starts_with(&canonical_dir) && canonical_file != canonical_dir {
        if let Ok(rel) = canonical_file.strip_prefix(&canonical_dir) {
            return reject_hidden_or_sensitive_relative_segments(rel).is_ok();
        }
    }
    false
}

fn authorize_source_file_path(path: &Path, authorized: &AuthorizedPaths) -> Result<String, String> {
    let canonical = docx_reader::validate_user_readable_file_path(path)?;
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| {
            "Desteklenmeyen dosya biçimi: yalnızca .txt, .docx veya .pdf seçilebilir.".to_string()
        })?;
    if !matches!(ext.as_str(), "txt" | "docx" | "pdf") {
        return Err(format!(
            "Desteklenmeyen dosya biçimi '.{ext}': yalnızca .txt, .docx veya .pdf seçilebilir."
        ));
    }
    authorized.authorize_file(canonical.clone());
    Ok(format_path_for_opener(&canonical))
}

fn authorize_external_audio_path(
    path: &Path,
    authorized: &AuthorizedPaths,
) -> Result<String, String> {
    let canonical = docx_reader::validate_user_readable_file_path(path)?;
    if !is_allowed_audio_extension(&canonical) {
        return Err(
            "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları seçilebilir."
                .to_string(),
        );
    }
    authorized.authorize_file(canonical.clone());
    Ok(format_path_for_opener(&canonical))
}

fn authorize_output_dir_path(path: &Path, authorized: &AuthorizedPaths) -> Result<String, String> {
    let raw = format_path_for_opener(path);
    let validated = settings::validate_output_dir(&raw)?;
    let canonical = std::fs::canonicalize(&validated).map_err(|e| {
        format!(
            "Seçilen klasör doğrulanamadı ({}): {e}",
            validated.display()
        )
    })?;
    crate::storage::reject_unc_or_device_canonical(&canonical)?;
    if !canonical.is_dir() {
        return Err("Seçilen yol geçerli bir klasör değil.".to_string());
    }
    authorized.authorize_dir(canonical.clone());
    Ok(format_path_for_opener(&canonical))
}

fn verify_authorized_source_file(
    path: &Path,
    authorized: &AuthorizedPaths,
) -> Result<PathBuf, String> {
    if crate::storage::reject_unc_and_device_paths(path).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let Some(canonical) = std::fs::canonicalize(path).ok() else {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    if !authorized.is_file_authorized(&canonical) {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let stripped = crate::storage::strip_windows_verbatim_prefix(&canonical);
    docx_reader::validate_user_readable_file_path(&stripped)
}

fn verify_archived_audio_target(raw_path: &Path, canonical: &Path) -> Result<(), String> {
    crate::storage::reject_unc_or_device_canonical(canonical)
        .map_err(|_| ACCESS_DENIED_FILE_ERROR.to_string())?;
    let raw_meta =
        std::fs::symlink_metadata(raw_path).map_err(|_| ACCESS_DENIED_FILE_ERROR.to_string())?;
    if raw_meta.file_type().is_symlink() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let stripped = crate::storage::strip_windows_verbatim_prefix(canonical);
    let canon_meta =
        std::fs::symlink_metadata(&stripped).map_err(|_| ACCESS_DENIED_FILE_ERROR.to_string())?;
    let file_name_ok = stripped
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| !n.starts_with('.'))
        .unwrap_or(false);
    if canon_meta.file_type().is_symlink()
        || !canon_meta.is_file()
        || !canonical.is_file()
        || !file_name_ok
        || !is_allowed_audio_extension(canonical)
        || !is_allowed_audio_extension(&stripped)
    {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    Ok(())
}

fn maybe_authorize_archived_original_audio(
    resolved: &Path,
    sessions_dir: &Path,
    authorized: &AuthorizedPaths,
) {
    if is_contained_in_dir(resolved, sessions_dir) {
        let is_original = resolved
            .file_name()
            .and_then(|n| n.to_str())
            .map(|name| name.to_ascii_lowercase().starts_with("original."))
            .unwrap_or(false);
        let stripped = crate::storage::strip_windows_verbatim_prefix(resolved);
        let not_symlink = std::fs::symlink_metadata(&stripped)
            .map(|m| !m.file_type().is_symlink() && m.is_file())
            .unwrap_or(false);
        if is_original && not_symlink && resolved.is_file() && is_allowed_audio_extension(resolved)
        {
            authorized.authorize_archived_audio(resolved.to_path_buf());
        }
    }
}

fn verify_authorized_external_audio(
    path: &Path,
    sessions_dir: &Path,
    authorized: &AuthorizedPaths,
) -> Result<PathBuf, String> {
    if crate::storage::reject_unc_and_device_paths(path).is_err()
        || !is_allowed_audio_extension(path)
    {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    let Some(canonical) = std::fs::canonicalize(path).ok() else {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical).is_err() {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }

    if is_contained_in_dir(&canonical, sessions_dir) {
        if !canonical.is_file() || !is_allowed_audio_extension(&canonical) {
            return Err(ACCESS_DENIED_FILE_ERROR.to_string());
        }
        return Ok(canonical);
    }

    if authorized.is_archived_audio_authorized(&canonical) {
        verify_archived_audio_target(path, &canonical)?;
        return Ok(canonical);
    }

    if !authorized.is_file_authorized(&canonical) {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }

    let stripped = crate::storage::strip_windows_verbatim_prefix(&canonical);
    let validated = docx_reader::validate_user_readable_file_path(&stripped)?;
    if !is_allowed_audio_extension(&validated) {
        return Err(ACCESS_DENIED_FILE_ERROR.to_string());
    }
    Ok(validated)
}

fn verify_authorized_output_dir_change(
    new_output_dir: Option<&str>,
    persisted_output_dir: Option<&str>,
    authorized: &AuthorizedPaths,
) -> Result<(), String> {
    let Some(raw_new) = new_output_dir else {
        return Ok(());
    };
    let trimmed_new = raw_new.trim();
    if let Some(raw_existing) = persisted_output_dir {
        if raw_existing.trim() == trimmed_new {
            return Ok(());
        }
        if let (Ok(validated_existing), Ok(validated_new)) = (
            settings::validate_output_dir(raw_existing),
            settings::validate_output_dir(raw_new),
        ) {
            if validated_existing == validated_new {
                return Ok(());
            }
        }
    }

    let candidate = Path::new(trimmed_new);
    if crate::storage::reject_unc_and_device_paths(candidate).is_err() {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }
    let Some(canonical_new) = std::fs::canonicalize(candidate).ok() else {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    };
    if crate::storage::reject_unc_or_device_canonical(&canonical_new).is_err() {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }
    if !authorized.is_dir_authorized(&canonical_new) {
        return Err(ACCESS_DENIED_DIR_ERROR.to_string());
    }

    settings::validate_output_dir(raw_new)?;
    Ok(())
}

async fn current_ui_language(app: &AppHandle) -> String {
    let Ok(config_dir) = resolve_app_data_dir(app) else {
        return crate::models::DEFAULT_UI_LANGUAGE.to_string();
    };
    tokio::task::spawn_blocking(move || {
        settings::load_settings_without_secret(&config_dir).ui_language
    })
    .await
    .unwrap_or_else(|_| crate::models::DEFAULT_UI_LANGUAGE.to_string())
}

#[tauri::command]
pub async fn pick_source_file(
    app: AppHandle,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<Option<String>, String> {
    let ui_lang = current_ui_language(&app).await;
    let filter_name = if ui_lang == "en" {
        "Documents"
    } else {
        "Belgeler"
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter(filter_name, &["txt", "docx", "pdf"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let Some(file_path) = rx
        .await
        .map_err(|_| "Dosya seçim penceresi beklenmedik şekilde kapandı.".to_string())?
    else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Seçilen dosya yolu çözümlenemedi: {e}"))?;
    let formatted = authorize_source_file_path(&path, authorized.inner())?;
    Ok(Some(formatted))
}

#[tauri::command]
pub async fn pick_external_audio_file(
    app: AppHandle,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<Option<String>, String> {
    let ui_lang = current_ui_language(&app).await;
    let filter_name = if ui_lang == "en" {
        "Audio Files"
    } else {
        "Ses Dosyaları"
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter(filter_name, &["mp3", "wav", "m4a", "ogg", "flac"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let Some(file_path) = rx
        .await
        .map_err(|_| "Ses dosyası seçim penceresi beklenmedik şekilde kapandı.".to_string())?
    else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Seçilen ses dosyası yolu çözümlenemedi: {e}"))?;
    let formatted = authorize_external_audio_path(&path, authorized.inner())?;
    Ok(Some(formatted))
}

#[tauri::command]
pub async fn pick_output_directory(
    app: AppHandle,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(folder_path) = rx
        .await
        .map_err(|_| "Klasör seçim penceresi beklenmedik şekilde kapandı.".to_string())?
    else {
        return Ok(None);
    };
    let path = folder_path
        .into_path()
        .map_err(|e| format!("Seçilen klasör yolu çözümlenemedi: {e}"))?;
    let formatted = authorize_output_dir_path(&path, authorized.inner())?;
    Ok(Some(formatted))
}

#[tauri::command]
pub async fn read_source_file(
    path: String,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<SourceDocument, String> {
    let raw_path = PathBuf::from(&path);
    let is_pdf_hint = raw_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    let mut pdf_permit = if is_pdf_hint {
        Some(
            Arc::clone(pdf_worker_semaphore())
                .acquire_owned()
                .await
                .map_err(|_| "Belge okuma kuyruğu kullanılamıyor.".to_string())?,
        )
    } else {
        None
    };

    let authorized_clone = authorized.inner().clone();
    let canonical = tokio::task::spawn_blocking(move || {
        verify_authorized_source_file(&raw_path, &authorized_clone)
    })
    .await
    .map_err(|e| format!("Belge doğrulama görevi başarısız: {e}"))??;

    let verified_path = crate::storage::strip_windows_verbatim_prefix(&canonical);
    let is_pdf = verified_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if is_pdf && pdf_permit.is_none() {
        pdf_permit = Some(
            Arc::clone(pdf_worker_semaphore())
                .acquire_owned()
                .await
                .map_err(|_| "Belge okuma kuyruğu kullanılamıyor.".to_string())?,
        );
    } else if !is_pdf {
        pdf_permit = None;
    }

    tokio::time::timeout(
        std::time::Duration::from_secs(SOURCE_FILE_READ_TIMEOUT_SECS + 5),
        tokio::task::spawn_blocking(move || {
            let _permit = pdf_permit;
            let current_canonical = std::fs::canonicalize(&verified_path)
                .map_err(|_| ACCESS_DENIED_FILE_ERROR.to_string())?;
            if current_canonical != canonical {
                return Err(ACCESS_DENIED_FILE_ERROR.to_string());
            }
            docx_reader::read_source_document(&verified_path)
        }),
    )
    .await
    .map_err(|_| {
        "Belge okuma zaman aşımına uğradı (20 sn); dosya çok karmaşık veya bozuk olabilir."
            .to_string()
    })?
    .map_err(|e| format!("Belge okuma görevi başarısız: {e}"))?
}

#[tauri::command]
pub fn list_tts_providers(
    registry: State<'_, ProviderRegistry>,
) -> Result<Vec<ProviderInfo>, String> {
    Ok(registry.list())
}

async fn prepare_tts_inner(
    app: &AppHandle,
    http_client: &reqwest::Client,
    registry: &ProviderRegistry,
    request: TtsRequest,
) -> Result<TtsResult, String> {
    let trimmed_text = request.text.trim();
    if trimmed_text.is_empty() {
        return Err("Seslendirilecek metin boş olamaz.".to_string());
    }
    if trimmed_text.chars().count() > MAX_TTS_TEXT_CHARS {
        return Err(format!(
            "Seslendirilecek metin {MAX_TTS_TEXT_CHARS} karakter sınırını aşıyor."
        ));
    }
    if request.tone.trim().chars().count() > MAX_TONE_CHARS {
        return Err(format!(
            "Ton açıklaması {MAX_TONE_CHARS} karakter sınırını aşıyor."
        ));
    }

    let config_dir = resolve_app_data_dir(app)?;
    let cache_dir = resolve_cache_dir(app)?;
    let config_dir_for_settings = config_dir.clone();
    let app_settings =
        tokio::task::spawn_blocking(move || settings::load_settings(&config_dir_for_settings))
            .await
            .map_err(|e| format!("Ayarlar okuma görevi başarısız: {e}"))?;
    let normalized_engine = request.engine.trim();

    if normalized_engine == EDGE_PROVIDER_ID {
        let voice =
            edge_voice_for_language(request.voice.as_deref(), &request.language, &app_settings);
        let edge_chunks =
            tts::chunker::chunk_text(trimmed_text, edge_chunk_max_chars_for_voice(&voice));
        if edge_chunks.is_empty() {
            return Err("Metin parçalanamadı.".to_string());
        }
        return synthesize_with_edge_cached(
            app,
            http_client,
            registry,
            &config_dir,
            &cache_dir,
            &request,
            edge_chunks,
            &voice,
            None,
        )
        .await;
    }

    let mut chunks = tts::chunker::chunk_text(trimmed_text, GEMINI_CHUNK_MAX_CHARS);

    if chunks.is_empty() {
        return Err("Metin parçalanamadı.".to_string());
    }

    let requested_provider = registry.get(normalized_engine);
    let provider = requested_provider
        .or_else(|| registry.get(GEMINI_LITE_PROVIDER_ID))
        .ok_or_else(|| format!("Desteklenmeyen TTS sağlayıcısı: {}", request.engine))?;
    let provider_info = provider.info();

    if provider_info.id == EDGE_PROVIDER_ID {
        let voice =
            edge_voice_for_language(request.voice.as_deref(), &request.language, &app_settings);
        let edge_chunks =
            tts::chunker::chunk_text(trimmed_text, edge_chunk_max_chars_for_voice(&voice));
        return synthesize_with_edge_cached(
            app,
            http_client,
            registry,
            &config_dir,
            &cache_dir,
            &request,
            edge_chunks,
            &voice,
            None,
        )
        .await;
    }

    let model = match request.model.as_deref().map(str::trim) {
        Some(m) if !m.is_empty() => m.to_string(),
        _ => {
            if provider_info.id == GEMINI_LITE_PROVIDER_ID
                && !app_settings.default_gemini_model.trim().is_empty()
            {
                app_settings.default_gemini_model.trim().to_string()
            } else {
                provider_info
                    .default_model
                    .clone()
                    .unwrap_or_else(|| app_settings.default_gemini_model.clone())
            }
        }
    };

    let voice = match request.voice.as_deref().map(str::trim) {
        Some(v) if !v.is_empty() => v.to_string(),
        _ => app_settings.default_gemini_voice.clone(),
    };

    let engine_id = if provider_info.id.starts_with("gemini") {
        format!("gemini:{model}")
    } else {
        provider_info.id.clone()
    };
    let cache_key = cache::build_cache_key(
        trimmed_text,
        &request.language,
        &request.speed,
        &request.tone,
        &engine_id,
        &voice,
    );

    let cache_dir_owned = cache_dir.clone();
    let config_dir_owned = config_dir.clone();
    let key_clone = cache_key.clone();
    let cached = tokio::task::spawn_blocking(move || {
        let hit = lookup_cache_with_timings(&cache_dir_owned, &key_clone);
        if hit.is_some() {
            usage::record_cache_hit(&config_dir_owned);
        }
        hit
    })
    .await
    .map_err(|e| format!("Önbellek okuma görevi başarısız: {e}"))?;

    if let Some((path, mime_type, timings)) = cached {
        if let Some(timings) = timings {
            tts::apply_chunk_timings(&mut chunks, &timings);
        }
        return Ok(TtsResult {
            cache_key,
            audio_path: path.to_string_lossy().to_string(),
            mime_type,
            from_cache: true,
            engine_used: provider_info.id.clone(),
            voice_used: Some(voice),
            fallback_notice: None,
            chunks,
        });
    }

    let api_key = app_settings.gemini_api_key.trim();
    if provider_info.requires_api_key && api_key.is_empty() {
        let edge_voice = edge_voice_for_language(None, &request.language, &app_settings);
        let edge_chunks =
            tts::chunker::chunk_text(trimmed_text, edge_chunk_max_chars_for_voice(&edge_voice));
        return synthesize_with_edge_cached(
            app,
            http_client,
            registry,
            &config_dir,
            &cache_dir,
            &request,
            edge_chunks,
            &edge_voice,
            Some(
                "Gemini API anahtarı kayıtlı değil; anahtarsız Edge Seslendirme kullanıldı (konuşmacı profilleri uygulanmaz)."
                    .to_string(),
            ),
        )
        .await;
    }

    let synthesis_result = {
        let ctx = TtsSynthesisContext {
            http_client,
            api_key,
            model: &model,
            voice: &voice,
            language: &request.language,
            speed: &request.speed,
            tone: &request.tone,
            chunks: &chunks,
            on_progress: None,
        };
        provider.synthesize(&ctx).await
    };

    match synthesis_result {
        Ok(audio) => {
            let cache_dir_owned = cache_dir.clone();
            let config_dir_owned = config_dir.clone();
            let key_clone = cache_key.clone();
            let audio_ext = audio.extension;
            let audio_bytes = audio.bytes;
            let chunk_timings = audio.chunk_timings;
            let chunk_calls = u32::try_from(chunk_timings.len())
                .unwrap_or(u32::MAX)
                .max(1);
            let (saved, chunk_timings) = tokio::task::spawn_blocking(
                move || -> Result<(PathBuf, Vec<tts::ChunkTiming>), String> {
                    let saved = write_cache_with_timings(
                        &cache_dir_owned,
                        &key_clone,
                        &audio_ext,
                        &audio_bytes,
                        &chunk_timings,
                    )?;
                    usage::record_gemini_tts_calls(&config_dir_owned, chunk_calls);
                    Ok((saved, chunk_timings))
                },
            )
            .await
            .map_err(|e| format!("Önbellek yazma görevi başarısız: {e}"))??;
            tts::apply_chunk_timings(&mut chunks, &chunk_timings);
            Ok(TtsResult {
                cache_key,
                audio_path: saved.to_string_lossy().to_string(),
                mime_type: audio.mime_type,
                from_cache: false,
                engine_used: provider_info.id.clone(),
                voice_used: Some(voice),
                fallback_notice: None,
                chunks,
            })
        }
        Err(TtsSynthError::RateLimited(_)) => {
            let config_dir_owned = config_dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                usage::record_gemini_rate_limited(&config_dir_owned);
            })
            .await;
            let edge_voice = edge_voice_for_language(None, &request.language, &app_settings);
            let edge_chunks =
                tts::chunker::chunk_text(trimmed_text, edge_chunk_max_chars_for_voice(&edge_voice));
            synthesize_with_edge_cached(
                app,
                http_client,
                registry,
                &config_dir,
                &cache_dir,
                &request,
                edge_chunks,
                &edge_voice,
                Some(
                    "Gemini ücretsiz kullanım sınırına ulaşıldı; ücretsiz Edge sesine geçildi. Ses kalitesi ve konuşmacı tonlarında farklılık olabilir."
                        .to_string(),
                ),
            )
            .await
        }
        Err(TtsSynthError::MissingApiKey(msg)) => {
            Err(format!("Gemini API anahtarı geçersiz veya yetkisiz: {msg}"))
        }
        Err(TtsSynthError::ProviderError(msg)) => Err(format!("Gemini TTS hatası: {msg}")),
    }
}

#[tauri::command]
pub async fn prepare_tts(
    app: AppHandle,
    http_client: State<'_, reqwest::Client>,
    registry: State<'_, ProviderRegistry>,
    request: TtsRequest,
) -> Result<TtsResult, String> {
    prepare_tts_inner(&app, http_client.inner(), registry.inner(), request).await
}

fn build_preview_tts_request(
    engine: &str,
    voice: &str,
    language: String,
    model: Option<String>,
) -> TtsRequest {
    let normalized_model = model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .map(ToOwned::to_owned);
    let trimmed_engine = engine.trim();
    let resolved_engine = if trimmed_engine == EDGE_PROVIDER_ID {
        EDGE_PROVIDER_ID.to_string()
    } else if normalized_model.as_deref() == Some(GEMINI_FLASH_DEFAULT_MODEL) {
        GEMINI_FLASH_PROVIDER_ID.to_string()
    } else {
        trimmed_engine.to_string()
    };

    let sample_text = if language.trim().eq_ignore_ascii_case("tr-en") {
        "Günaydın, simültane çeviri kabinine hoş geldin."
    } else {
        "Good morning, welcome to the simultaneous interpreting booth."
    };

    let trimmed_voice = voice.trim();
    TtsRequest {
        text: sample_text.to_string(),
        language,
        speed: "intermediate".to_string(),
        tone: "diplomatic".to_string(),
        engine: resolved_engine,
        model: normalized_model,
        voice: if trimmed_voice.is_empty() {
            None
        } else {
            Some(trimmed_voice.to_string())
        },
    }
}

#[tauri::command]
pub async fn preview_voice(
    app: AppHandle,
    http_client: State<'_, reqwest::Client>,
    registry: State<'_, ProviderRegistry>,
    engine: String,
    voice: String,
    language: String,
    model: Option<String>,
) -> Result<TtsResult, String> {
    let request = build_preview_tts_request(&engine, &voice, language, model);
    if request.engine != EDGE_PROVIDER_ID {
        let config_dir = resolve_app_data_dir(&app)?;
        let app_settings =
            tokio::task::spawn_blocking(move || settings::load_settings(&config_dir))
                .await
                .map_err(|e| format!("Ayarlar okuma görevi başarısız: {e}"))?;
        if app_settings.gemini_api_key.trim().is_empty() {
            return Err("Gemini seslerini önizlemek için önce API anahtarını gir.".to_string());
        }
    }

    prepare_tts_inner(&app, http_client.inner(), registry.inner(), request).await
}

#[tauri::command]
pub async fn read_binary_file(
    app: AppHandle,
    path: String,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<tauri::ipc::Response, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let cache_dir = resolve_cache_dir(&app)?;
    let app_clone = app.clone();
    let authorized_clone = authorized.inner().clone();
    let bytes = tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        let allowed = [cache_dir.as_path(), sessions_dir.as_path()];
        let verified = resolve_scoped_binary_path(Path::new(&path), &allowed)?;
        let bytes = docx_reader::read_file_bounded(
            &verified,
            MAX_AUDIO_FILE_BYTES,
            "Ses dosyası 150 MB güvenlik sınırını aşıyor.",
        )?;
        maybe_authorize_archived_original_audio(&verified, &sessions_dir, &authorized_clone);
        Ok::<Vec<u8>, String>(bytes)
    })
    .await
    .map_err(|e| format!("Ses dosyası okuma görevi başarısız: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn read_external_audio_file(
    app: AppHandle,
    path: String,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<tauri::ipc::Response, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    let authorized_clone = authorized.inner().clone();
    let bytes = tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        let canonical =
            verify_authorized_external_audio(Path::new(&path), &sessions_dir, &authorized_clone)?;
        let verified_path = crate::storage::strip_windows_verbatim_prefix(&canonical);
        let current_canonical = std::fs::canonicalize(&verified_path)
            .map_err(|_| ACCESS_DENIED_FILE_ERROR.to_string())?;
        if current_canonical != canonical {
            return Err(ACCESS_DENIED_FILE_ERROR.to_string());
        }
        let bytes = read_external_audio_bytes(&verified_path, &sessions_dir, &authorized_clone)?;
        maybe_authorize_archived_original_audio(&canonical, &sessions_dir, &authorized_clone);
        Ok::<Vec<u8>, String>(bytes)
    })
    .await
    .map_err(|e| format!("Harici ses dosyası okuma görevi başarısız: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn get_cache_stats(app: AppHandle) -> Result<CacheStats, String> {
    let cache_dir = resolve_cache_dir(&app)?;
    tokio::task::spawn_blocking(move || cache::get_cache_stats(&cache_dir))
        .await
        .map_err(|e| format!("Önbellek istatistikleri okunamadı: {e}"))?
}

#[tauri::command]
pub async fn clear_tts_cache(app: AppHandle) -> Result<CacheStats, String> {
    let cache_dir = resolve_cache_dir(&app)?;
    tokio::task::spawn_blocking(move || cache::clear_cache(&cache_dir))
        .await
        .map_err(|e| format!("Önbellek temizleme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn save_session(
    app: AppHandle,
    mut payload: SaveSessionPayload,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let cache_dir = resolve_cache_dir(&app)?;
    let app_clone = app.clone();
    let authorized_clone = authorized.inner().clone();

    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;

        let expected_external = if payload.engine_used == "external" {
            let canonical = verify_authorized_external_audio(
                Path::new(&payload.tts_audio_path),
                &sessions_dir,
                &authorized_clone,
            )?;
            let auth_kind = if authorized_clone.is_archived_audio_authorized(&canonical) {
                sessions::ExternalAudioAuth::ArchivedOriginal
            } else {
                sessions::ExternalAudioAuth::UserPicked
            };
            payload.tts_audio_path = format_path_for_opener(&canonical);
            Some((canonical, auth_kind))
        } else {
            None
        };

        let saved =
            sessions::save_session_with_auth(&sessions_dir, &cache_dir, payload, |verified| {
                match expected_external.as_ref() {
                    Some((expected, kind)) if expected == verified => *kind,
                    _ => sessions::ExternalAudioAuth::Denied,
                }
            })?;

        if !saved.original_audio_path.is_empty() {
            if let Ok(canon_orig) = std::fs::canonicalize(&saved.original_audio_path) {
                maybe_authorize_archived_original_audio(
                    &canon_orig,
                    &sessions_dir,
                    &authorized_clone,
                );
            }
        }

        Ok(saved)
    })
    .await
    .map_err(|e| format!("Oturum kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn update_session_mix(
    app: AppHandle,
    payload: UpdateMixPayload,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        sessions::update_session_mix(&sessions_dir, payload)
    })
    .await
    .map_err(|e| format!("Miks güncelleme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn save_session_mix_settings(
    app: AppHandle,
    payload: SaveMixSettingsPayload,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        sessions::update_session_mix_settings(
            &sessions_dir,
            &payload.session_id,
            payload.original_gain,
            payload.translation_gain,
            payload.sync_offset_ms,
            payload.normalize,
            payload.stereo_split,
        )
    })
    .await
    .map_err(|e| format!("Miks ayarları kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn save_session_mp3(
    app: AppHandle,
    session_id: String,
    file_name: String,
    mp3_base64: String,
) -> Result<String, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        sessions::save_session_mp3(&sessions_dir, &session_id, &file_name, &mp3_base64)
    })
    .await
    .map_err(|e| format!("MP3 kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn list_sessions(app: AppHandle) -> Result<Vec<SessionMetadata>, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    let authorized_clone = app.state::<AuthorizedPaths>().inner().clone();
    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&config_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        let listed = sessions::list_sessions(&sessions_dir)?;
        for item in &listed {
            if !item.original_audio_path.is_empty() {
                if let Ok(canon_orig) = std::fs::canonicalize(&item.original_audio_path) {
                    maybe_authorize_archived_original_audio(
                        &canon_orig,
                        &sessions_dir,
                        &authorized_clone,
                    );
                }
            }
        }
        Ok(listed)
    })
    .await
    .map_err(|e| format!("Oturum listeleme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn trash_session(
    app: AppHandle,
    session_id: String,
) -> Result<Vec<SessionMetadata>, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    #[cfg(target_os = "windows")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("kabin-trash-sta".to_string())
            .spawn(move || {
                let result = (|| {
                    let app_settings = settings::load_settings_without_secret(&config_dir);
                    let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
                    sessions::trash_session(&sessions_dir, &session_id)
                })();
                let _ = tx.send(result);
            })
            .map_err(|e| format!("Oturum silme iş parçacığı başlatılamadı: {e}"))?;
        rx.await
            .map_err(|_| "Oturum silme görevi beklenmedik şekilde sonlandı.".to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        tokio::task::spawn_blocking(move || {
            let app_settings = settings::load_settings_without_secret(&config_dir);
            let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
            sessions::trash_session(&sessions_dir, &session_id)
        })
        .await
        .map_err(|e| format!("Oturum silme görevi başarısız: {e}"))?
    }
}

#[tauri::command]
pub async fn trash_all_sessions(app: AppHandle) -> Result<Vec<SessionMetadata>, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_clone = app.clone();
    #[cfg(target_os = "windows")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("kabin-trash-all-sta".to_string())
            .spawn(move || {
                let result = (|| {
                    let app_settings = settings::load_settings_without_secret(&config_dir);
                    let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
                    sessions::trash_all_sessions(&sessions_dir)
                })();
                let _ = tx.send(result);
            })
            .map_err(|e| format!("Oturum silme iş parçacığı başlatılamadı: {e}"))?;
        rx.await
            .map_err(|_| "Oturum silme görevi beklenmedik şekilde sonlandı.".to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        tokio::task::spawn_blocking(move || {
            let app_settings = settings::load_settings_without_secret(&config_dir);
            let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
            sessions::trash_all_sessions(&sessions_dir)
        })
        .await
        .map_err(|e| format!("Oturum silme görevi başarısız: {e}"))?
    }
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    Ok(crate::updater::check_for_updates(env!("CARGO_PKG_VERSION"), None).await)
}

#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    tokio::task::spawn_blocking(move || settings::load_settings(&config_dir).redacted_for_ui())
        .await
        .map_err(|e| format!("Ayarlar okuma görevi başarısız: {e}"))
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    mut settings: AppSettings,
    authorized: State<'_, AuthorizedPaths>,
) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let authorized_clone = authorized.inner().clone();
    let saved = tokio::task::spawn_blocking(move || {
        let persisted = settings::load_settings_without_secret(&config_dir);
        verify_authorized_output_dir_change(
            settings.output_dir.as_deref(),
            persisted.output_dir.as_deref(),
            &authorized_clone,
        )?;
        settings.gemini_api_key = String::new();
        let saved = crate::storage::settings::save_settings(&config_dir, &settings)?;
        Ok::<AppSettings, String>(saved.redacted_for_ui())
    })
    .await
    .map_err(|e| format!("Ayarlar kaydetme görevi başarısız: {e}"))??;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(crate::window_title_for_language(&saved.ui_language));
    }
    Ok(saved)
}

#[tauri::command]
pub async fn set_gemini_api_key(app: AppHandle, api_key: String) -> Result<AppSettings, String> {
    let validated = settings::validate_gemini_api_key(&api_key)?.to_string();
    let config_dir = resolve_app_data_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let saved = settings::set_gemini_api_key(&config_dir, &validated)?;
        Ok(saved.redacted_for_ui())
    })
    .await
    .map_err(|e| format!("API anahtarı kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn clear_gemini_api_key(app: AppHandle) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let cleared = settings::clear_gemini_api_key(&config_dir)?;
        Ok(cleared.redacted_for_ui())
    })
    .await
    .map_err(|e| format!("API anahtarı silme görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn open_path_in_explorer(app: AppHandle, path: String) -> Result<(), String> {
    let app_data_dir = resolve_app_data_dir(&app)?;
    let cache_dir = resolve_cache_dir(&app)?;
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let app_settings = settings::load_settings_without_secret(&app_data_dir);
        let sessions_dir = resolve_sessions_dir(&app_clone, &app_settings)?;
        let allowed = [
            sessions_dir.as_path(),
            cache_dir.as_path(),
            app_data_dir.as_path(),
        ];
        let verified = resolve_scoped_explorer_dir(Path::new(&path), &allowed)?;
        let display_path = format_path_for_opener(&verified);
        #[cfg(target_os = "macos")]
        {
            app_clone
                .opener()
                .reveal_item_in_dir(&display_path)
                .map_err(|e| format!("Klasör açılamadı: {e}"))
        }
        #[cfg(not(target_os = "macos"))]
        {
            app_clone
                .opener()
                .open_path(display_path, None::<&str>)
                .map_err(|e| format!("Klasör açılamadı: {e}"))
        }
    })
    .await
    .map_err(|e| format!("Klasör açma görevi başarısız: {e}"))?
}

fn validate_external_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed == ALLOWED_AI_STUDIO_API_KEY_URL {
        return Ok(trimmed.to_string());
    }
    let repo = crate::updater::resolve_github_repo(None);
    if let Some(allowed) =
        crate::updater::sanitize_release_url_for_repo(Some(trimmed.to_string()), &repo)
    {
        return Ok(allowed);
    }
    Err(
        "İzin verilmeyen harici bağlantı: yalnızca Google AI Studio API sayfası ve Kabin sürüm sayfaları açılabilir."
            .to_string(),
    )
}

#[tauri::command]
pub async fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let allowed = validate_external_url(&url)?;
    tokio::task::spawn_blocking(move || {
        app.opener()
            .open_url(allowed, None::<&str>)
            .map_err(|e| format!("Harici bağlantı açılamadı: {e}"))
    })
    .await
    .map_err(|e| format!("Harici bağlantı açma görevi başarısız: {e}"))?
}

#[tauri::command]
pub async fn get_daily_usage(app: AppHandle) -> Result<DailyUsageStats, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    tokio::task::spawn_blocking(move || usage::load_usage(&config_dir))
        .await
        .map_err(|e| format!("Kullanım istatistikleri okunamadı: {e}"))
}

#[tauri::command]
pub async fn polish_speech_text(
    app: AppHandle,
    http_client: State<'_, reqwest::Client>,
    request: PolishTextRequest,
) -> Result<PolishTextResult, String> {
    let trimmed = request.text.trim();
    if trimmed.is_empty() {
        return Err("Düzenlenecek metin boş olamaz.".to_string());
    }
    if trimmed.chars().count() > MAX_POLISH_TEXT_CHARS {
        return Err(format!(
            "Düzenlenecek metin {MAX_POLISH_TEXT_CHARS} karakter sınırını aşıyor."
        ));
    }
    if request.tone.trim().chars().count() > MAX_TONE_CHARS {
        return Err(format!(
            "Ton açıklaması {MAX_TONE_CHARS} karakter sınırını aşıyor."
        ));
    }

    let config_dir = resolve_app_data_dir(&app)?;
    let config_dir_for_settings = config_dir.clone();
    let app_settings =
        tokio::task::spawn_blocking(move || settings::load_settings(&config_dir_for_settings))
            .await
            .map_err(|e| format!("Ayarlar okuma görevi başarısız: {e}"))?;
    let api_key = app_settings.gemini_api_key.trim();

    if api_key.is_empty() {
        let owned = trimmed.to_string();
        let cleaned =
            tokio::task::spawn_blocking(move || tts::text_polish::polish_speech_local(&owned))
                .await
                .map_err(|e| format!("Metin düzenleme görevi başarısız: {e}"))?;
        return Ok(PolishTextResult {
            text: cleaned,
            mode: "local".to_string(),
            notice: Some(
                "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir."
                    .to_string(),
            ),
        });
    }

    match tts::text_polish::polish_speech_gemini_with_client(
        http_client.inner(),
        api_key,
        trimmed,
        &request.language,
        &request.tone,
    )
    .await
    {
        Ok(polished) => {
            let config_dir_owned = config_dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                usage::record_gemini_text_polish_call(&config_dir_owned);
            })
            .await;
            Ok(PolishTextResult {
                text: polished,
                mode: "gemini".to_string(),
                notice: None,
            })
        }
        Err(err) => {
            let owned = trimmed.to_string();
            let rate_limited = err.rate_limited;
            let config_dir_owned = config_dir.clone();
            let cleaned = tokio::task::spawn_blocking(move || {
                if rate_limited {
                    usage::record_gemini_rate_limited(&config_dir_owned);
                }
                tts::text_polish::polish_speech_local(&owned)
            })
            .await
            .map_err(|e| format!("Metin düzenleme görevi başarısız: {e}"))?;
            Ok(PolishTextResult {
                text: cleaned,
                mode: "local".to_string(),
                notice: Some(format!(
                    "Gemini metin servisi yanıt vermedi ({}); temel yerel paragraf ve biçim temizliği uygulandı.",
                    err.message
                )),
            })
        }
    }
}

#[tauri::command]
pub async fn generate_speech_title(
    app: AppHandle,
    http_client: State<'_, reqwest::Client>,
    request: GenerateTitleRequest,
) -> Result<Option<String>, String> {
    let trimmed = request.text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_POLISH_TEXT_CHARS {
        return Err(format!(
            "Başlık oluşturulacak metin {MAX_POLISH_TEXT_CHARS} karakter sınırını aşıyor."
        ));
    }

    let config_dir = resolve_app_data_dir(&app)?;
    let config_dir_for_settings = config_dir.clone();
    let app_settings =
        tokio::task::spawn_blocking(move || settings::load_settings(&config_dir_for_settings))
            .await
            .map_err(|e| format!("Ayarlar okuma görevi başarısız: {e}"))?;
    let api_key = app_settings.gemini_api_key.trim();
    if api_key.is_empty() {
        return Ok(None);
    }

    match tts::text_polish::generate_speech_title_gemini_with_client(
        http_client.inner(),
        api_key,
        trimmed,
        &request.language,
    )
    .await
    {
        Ok(title) => {
            let config_dir_owned = config_dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                usage::record_gemini_text_polish_call(&config_dir_owned);
            })
            .await;
            Ok(Some(title))
        }
        Err(err) => {
            if err.rate_limited {
                let config_dir_owned = config_dir.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    usage::record_gemini_rate_limited(&config_dir_owned);
                })
                .await;
            }
            Err(err.message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn scoped_binary_path_allows_cache_and_sessions_files_and_rejects_outside() {
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("tts_cache");
        let sessions_dir = dir.path().join("sessions");
        let session_folder = sessions_dir.join("nato_deneme-01");
        let outside_dir = dir.path().join("outside");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&session_folder).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let cache_file = cache_dir.join("sample.mp3");
        let session_file = session_folder.join("mix.wav");
        let outside_file = outside_dir.join("secret.txt");
        fs::write(&cache_file, b"MP3").unwrap();
        fs::write(&session_file, b"WAV").unwrap();
        fs::write(&outside_file, b"SECRET").unwrap();

        let roots = [cache_dir.as_path(), sessions_dir.as_path()];

        assert_eq!(
            resolve_scoped_binary_path(&cache_file, &roots).unwrap(),
            fs::canonicalize(&cache_file).unwrap()
        );
        assert_eq!(
            resolve_scoped_binary_path(&session_file, &roots).unwrap(),
            fs::canonicalize(&session_file).unwrap()
        );
        assert!(resolve_scoped_binary_path(&outside_file, &roots).is_err());
        assert!(resolve_scoped_binary_path(
            &cache_dir.join("..").join("outside").join("secret.txt"),
            &roots
        )
        .is_err());
        assert!(resolve_scoped_binary_path(&session_folder, &roots).is_err());
    }

    #[test]
    fn scoped_explorer_dir_allows_only_app_directories_and_rejects_files_or_outside() {
        let dir = tempdir().unwrap();
        let app_data_dir = dir.path().join("appdata");
        let cache_dir = app_data_dir.join("tts_cache");
        let sessions_dir = dir.path().join("sessions");
        let session_folder = sessions_dir.join("eu_deneme-01");
        let outside_dir = dir.path().join("system");
        fs::create_dir_all(&cache_dir).unwrap();
        fs::create_dir_all(&session_folder).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let executable_inside = session_folder.join("payload.exe");
        fs::write(&executable_inside, b"MZ").unwrap();

        let roots = [
            sessions_dir.as_path(),
            cache_dir.as_path(),
            app_data_dir.as_path(),
        ];

        assert_eq!(
            resolve_scoped_explorer_dir(&sessions_dir, &roots).unwrap(),
            fs::canonicalize(&sessions_dir).unwrap()
        );
        assert_eq!(
            resolve_scoped_explorer_dir(&session_folder, &roots).unwrap(),
            fs::canonicalize(&session_folder).unwrap()
        );
        assert_eq!(
            resolve_scoped_explorer_dir(&cache_dir, &roots).unwrap(),
            fs::canonicalize(&cache_dir).unwrap()
        );
        assert_eq!(
            resolve_scoped_explorer_dir(&app_data_dir, &roots).unwrap(),
            fs::canonicalize(&app_data_dir).unwrap()
        );
        assert!(resolve_scoped_explorer_dir(&executable_inside, &roots).is_err());
        assert!(resolve_scoped_explorer_dir(&outside_dir, &roots).is_err());
        assert!(
            resolve_scoped_explorer_dir(&sessions_dir.join("..").join("system"), &roots).is_err()
        );
    }

    #[test]
    fn scoped_binary_path_enforces_audio_extension_allowlist() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let session_folder = sessions_dir.join("nato_deneme-01");
        fs::create_dir_all(&session_folder).unwrap();

        let json_file = session_folder.join("session.json");
        let ogg_file = session_folder.join("voice.ogg");
        fs::write(&json_file, b"{}").unwrap();
        fs::write(&ogg_file, b"OggS").unwrap();

        let roots = [sessions_dir.as_path()];
        assert!(resolve_scoped_binary_path(&json_file, &roots).is_err());
        assert!(resolve_scoped_binary_path(&ogg_file, &roots).is_ok());
    }

    #[test]
    fn read_external_audio_bytes_enforces_allowlist_and_blocks_sensitive_paths() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        let mp3_file = dir.path().join("speech.mp3");
        let txt_file = dir.path().join("notes.txt");
        let dot_audio = dir.path().join(".hidden.wav");
        fs::write(&mp3_file, b"ID3AUDIO").unwrap();
        fs::write(&txt_file, b"hello").unwrap();
        fs::write(&dot_audio, b"RIFF").unwrap();

        let authorized = AuthorizedPaths::new();
        assert_eq!(
            read_external_audio_bytes(&mp3_file, &sessions_dir, &authorized).unwrap(),
            b"ID3AUDIO"
        );
        assert!(read_external_audio_bytes(&txt_file, &sessions_dir, &authorized).is_err());
        assert!(read_external_audio_bytes(&dot_audio, &sessions_dir, &authorized).is_err());
        assert!(read_external_audio_bytes(
            Path::new(r"\\attacker\share\a.wav"),
            &sessions_dir,
            &authorized
        )
        .is_err());
        assert!(
            read_external_audio_bytes(Path::new(r"\\.\CON"), &sessions_dir, &authorized).is_err()
        );
    }

    #[test]
    fn open_external_url_allowlist_permits_only_ai_studio_and_kabin_releases() {
        assert_eq!(
            validate_external_url("https://aistudio.google.com/apikey").unwrap(),
            "https://aistudio.google.com/apikey"
        );
        assert_eq!(
            validate_external_url("  https://github.com/ismimberkay/kabin/releases/tag/v0.2.0  ")
                .unwrap(),
            "https://github.com/ismimberkay/kabin/releases/tag/v0.2.0"
        );

        for bad in [
            "https://aistudio.google.com/apikey?next=https://evil.example",
            "https://aistudio.google.com/apikey/extra",
            "https://github.com/ismimberkay/kabin",
            "https://github.com/ismimberkay/kabin/issues/1",
            "https://github.com/ismimberkay/kabin/releases/",
            "https://github.com/ismimberkay/kabin/releases/%2e%2e/issues",
            "https://github.com/ismimberkay/kabin/releases/tag/v0.2.0\x00",
            "https://github.com/attacker/kabin/releases/tag/v0.2.0",
            "http://aistudio.google.com/apikey",
            "file:///C:/Windows/System32/calc.exe",
            "mailto:test@example.com",
            "javascript:alert(1)",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected URL '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn edge_voice_for_language_normalizes_language_and_rejects_invalid_voices() {
        let mut settings = AppSettings::default();
        assert_eq!(
            edge_voice_for_language(Some("Kore"), "en-tr", &settings),
            "en-US-AriaNeural"
        );
        assert_eq!(
            edge_voice_for_language(Some("en-US-AndrewMultilingualNeural"), "en-tr", &settings),
            "en-US-AriaNeural"
        );
        assert_eq!(
            edge_voice_for_language(Some("en-US-AvaMultilingualNeural"), "en-tr", &settings),
            "en-US-AriaNeural"
        );
        assert_eq!(
            edge_voice_for_language(Some("Kore"), "TR-EN", &settings),
            "tr-TR-AhmetNeural"
        );
        assert_eq!(
            edge_voice_for_language(Some("en-GB-RyanNeural"), "en-tr", &settings),
            "en-GB-RyanNeural"
        );

        settings.default_edge_voice_en = "Kore".to_string();
        settings.default_edge_voice_tr = "Puck".to_string();
        assert_eq!(
            edge_voice_for_language(None, "en-tr", &settings),
            "en-US-AriaNeural"
        );
        assert_eq!(
            edge_voice_for_language(None, " tr-en ", &settings),
            "tr-TR-AhmetNeural"
        );
        assert_eq!(
            edge_chunk_max_chars_for_voice("en-US-AriaNeural"),
            EDGE_CHUNK_MAX_CHARS
        );
        assert_eq!(
            edge_chunk_max_chars_for_voice("en-US-EmmaMultilingualNeural"),
            EDGE_MULTILINGUAL_CHUNK_MAX_CHARS
        );
    }

    #[test]
    fn scoped_explorer_dir_rejects_macos_executable_bundles() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        let roots = [sessions_dir.as_path()];

        for bundle_name in [
            "Evil.app",
            "Evil.APP",
            "Run.workflow",
            "Task.action",
            "Pane.prefPane",
            "Lib.bundle",
            "Ext.plugin",
            "Installer.pkg",
            "Suite.mpkg",
            "Driver.kext",
            "Service.xpc",
            "Core.framework",
        ] {
            let bundle_dir = sessions_dir.join(bundle_name);
            let nested = bundle_dir.join("Contents").join("Resources");
            fs::create_dir_all(&nested).unwrap();
            assert!(
                resolve_scoped_explorer_dir(&bundle_dir, &roots).is_err(),
                "expected bundle '{bundle_name}' to be rejected"
            );
            assert!(
                resolve_scoped_explorer_dir(&nested, &roots).is_err(),
                "expected nested dir inside '{bundle_name}' to be rejected"
            );
        }

        let safe_dir = sessions_dir.join("nato_briefing-01");
        fs::create_dir_all(&safe_dir).unwrap();
        assert!(resolve_scoped_explorer_dir(&safe_dir, &roots).is_ok());
    }

    #[test]
    fn scoped_binary_path_rejects_dotfiles_and_sensitive_directories() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        let roots = [sessions_dir.as_path()];

        let hidden_file = sessions_dir.join(".hidden.mp3");
        fs::write(&hidden_file, b"MP3").unwrap();
        assert!(resolve_scoped_binary_path(&hidden_file, &roots).is_err());

        let hidden_dir = sessions_dir.join(".secret_folder");
        fs::create_dir_all(&hidden_dir).unwrap();
        let file_in_hidden = hidden_dir.join("voice.wav");
        fs::write(&file_in_hidden, b"RIFF").unwrap();
        assert!(resolve_scoped_binary_path(&file_in_hidden, &roots).is_err());

        for sensitive in [".ssh", ".aws", ".gnupg", ".kube", ".docker", ".git"] {
            let sens_dir = sessions_dir.join(sensitive);
            fs::create_dir_all(&sens_dir).unwrap();
            let audio = sens_dir.join("leak.ogg");
            fs::write(&audio, b"OggS").unwrap();
            assert!(
                resolve_scoped_binary_path(&audio, &roots).is_err(),
                "expected sensitive dir '{sensitive}' to be rejected"
            );
        }

        let normal_file = sessions_dir.join("normal_session").join("mix.wav");
        fs::create_dir_all(normal_file.parent().unwrap()).unwrap();
        fs::write(&normal_file, b"RIFF").unwrap();
        assert!(resolve_scoped_binary_path(&normal_file, &roots).is_ok());
    }

    #[test]
    fn authorized_paths_verifies_picked_files_and_dirs_and_rejects_unpicked() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let saved_session = sessions_dir.join("briefing_deneme-01");
        let output_dir = dir.path().join("custom_out");
        let unpicked_dir = dir.path().join("unpicked_out");
        fs::create_dir_all(&saved_session).unwrap();
        fs::create_dir_all(&output_dir).unwrap();
        fs::create_dir_all(&unpicked_dir).unwrap();

        let source_doc = dir.path().join("speech.txt");
        let unpicked_doc = dir.path().join("secret.txt");
        let external_audio = dir.path().join("talk.mp3");
        let unpicked_audio = dir.path().join("other.mp3");
        let saved_audio = saved_session.join("original.mp3");
        fs::write(&source_doc, b"hello").unwrap();
        fs::write(&unpicked_doc, b"secret").unwrap();
        fs::write(&external_audio, b"ID3").unwrap();
        fs::write(&unpicked_audio, b"ID3").unwrap();
        fs::write(&saved_audio, b"ID3").unwrap();

        let authorized = AuthorizedPaths::new();

        assert!(verify_authorized_source_file(&source_doc, &authorized).is_err());
        let picked_doc = authorize_source_file_path(&source_doc, &authorized).unwrap();
        assert!(verify_authorized_source_file(Path::new(&picked_doc), &authorized).is_ok());
        assert!(verify_authorized_source_file(&unpicked_doc, &authorized).is_err());

        assert!(
            verify_authorized_external_audio(&external_audio, &sessions_dir, &authorized).is_err()
        );
        let picked_audio = authorize_external_audio_path(&external_audio, &authorized).unwrap();
        assert!(verify_authorized_external_audio(
            Path::new(&picked_audio),
            &sessions_dir,
            &authorized
        )
        .is_ok());
        assert!(
            verify_authorized_external_audio(&unpicked_audio, &sessions_dir, &authorized).is_err()
        );
        assert!(verify_authorized_external_audio(&saved_audio, &sessions_dir, &authorized).is_ok());

        let unpicked_dir_str = unpicked_dir.to_string_lossy().to_string();
        assert!(
            verify_authorized_output_dir_change(Some(&unpicked_dir_str), None, &authorized)
                .is_err()
        );
        assert!(
            verify_authorized_output_dir_change(None, Some(&unpicked_dir_str), &authorized).is_ok()
        );
        assert!(verify_authorized_output_dir_change(
            Some(&unpicked_dir_str),
            Some(&unpicked_dir_str),
            &authorized
        )
        .is_ok());

        let picked_dir = authorize_output_dir_path(&output_dir, &authorized).unwrap();
        assert!(verify_authorized_output_dir_change(Some(&picked_dir), None, &authorized).is_ok());
    }

    #[test]
    fn uniform_access_denied_error_eliminates_existence_oracle() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        let outside_dir = dir.path().join("outside");
        let ssh_dir = outside_dir.join(".ssh");
        let bundle_dir = outside_dir.join("Fake.app");
        fs::create_dir_all(&sessions_dir).unwrap();
        fs::create_dir_all(&ssh_dir).unwrap();
        fs::create_dir_all(&bundle_dir).unwrap();

        let normal_txt = outside_dir.join("normal.txt");
        let dot_txt = outside_dir.join(".env.txt");
        let ssh_txt = ssh_dir.join("id_rsa.txt");
        let normal_mp3 = outside_dir.join("normal.mp3");
        let dot_mp3 = outside_dir.join(".hidden.mp3");
        let missing_txt = outside_dir.join("does_not_exist.txt");
        let missing_mp3 = outside_dir.join("does_not_exist.mp3");
        let missing_dir = outside_dir.join("does_not_exist_dir");
        fs::write(&normal_txt, b"hello").unwrap();
        fs::write(&dot_txt, b"secret").unwrap();
        fs::write(&ssh_txt, b"key").unwrap();
        fs::write(&normal_mp3, b"ID3").unwrap();
        fs::write(&dot_mp3, b"ID3").unwrap();

        let authorized = AuthorizedPaths::new();
        let expected_file_err = "Erişim reddedildi: izin verilmeyen dosya yolu.";
        let expected_dir_err = "Erişim reddedildi: izin verilmeyen klasör yolu.";

        for probe in [
            missing_txt.as_path(),
            outside_dir.as_path(),
            dot_txt.as_path(),
            ssh_txt.as_path(),
            normal_txt.as_path(),
        ] {
            assert_eq!(
                verify_authorized_source_file(probe, &authorized).unwrap_err(),
                expected_file_err
            );
        }

        let roots = [sessions_dir.as_path()];
        let in_scope_pdf = sessions_dir.join("secret.pdf");
        let in_scope_missing_pdf = sessions_dir.join("missing.pdf");
        let in_scope_bundle = sessions_dir.join("Evil.app");
        let in_scope_missing_bundle = sessions_dir.join("Missing.app");
        fs::write(&in_scope_pdf, b"%PDF").unwrap();
        fs::create_dir_all(&in_scope_bundle).unwrap();

        for probe in [
            missing_mp3.as_path(),
            outside_dir.as_path(),
            dot_mp3.as_path(),
            normal_mp3.as_path(),
            normal_txt.as_path(),
            in_scope_pdf.as_path(),
            in_scope_missing_pdf.as_path(),
        ] {
            assert_eq!(
                resolve_scoped_binary_path(probe, &roots).unwrap_err(),
                expected_file_err
            );
            assert_eq!(
                verify_authorized_external_audio(probe, &sessions_dir, &authorized).unwrap_err(),
                expected_file_err
            );
        }

        for probe in [
            missing_dir.as_path(),
            normal_txt.as_path(),
            outside_dir.as_path(),
            bundle_dir.as_path(),
            in_scope_bundle.as_path(),
            in_scope_missing_bundle.as_path(),
        ] {
            assert_eq!(
                resolve_scoped_explorer_dir(probe, &roots).unwrap_err(),
                expected_dir_err
            );
        }

        for probe in [
            missing_dir.to_string_lossy().to_string(),
            normal_txt.to_string_lossy().to_string(),
            outside_dir.to_string_lossy().to_string(),
            ssh_dir.to_string_lossy().to_string(),
            r"C:\Windows".to_string(),
            "/etc".to_string(),
        ] {
            assert_eq!(
                verify_authorized_output_dir_change(Some(&probe), None, &authorized).unwrap_err(),
                expected_dir_err
            );
        }
    }

    #[test]
    fn linux_local_share_recordings_allows_external_audio_retry() {
        let dir = tempdir().unwrap();
        let sessions_dir = dir
            .path()
            .join(".local")
            .join("share")
            .join("app.kabin.studio")
            .join("recordings");
        let saved_session = sessions_dir.join("nato_deneme-01");
        fs::create_dir_all(&saved_session).unwrap();

        let saved_audio = saved_session.join("original.mp3");
        let hidden_audio = saved_session.join(".hidden.mp3");
        fs::write(&saved_audio, b"ID3LINUXRETRY").unwrap();
        fs::write(&hidden_audio, b"ID3HIDDEN").unwrap();

        let authorized = AuthorizedPaths::new();
        let verified =
            verify_authorized_external_audio(&saved_audio, &sessions_dir, &authorized).unwrap();
        assert_eq!(verified, fs::canonicalize(&saved_audio).unwrap());
        let verified_stripped = crate::storage::strip_windows_verbatim_prefix(&verified);
        assert_eq!(
            read_external_audio_bytes(&verified_stripped, &sessions_dir, &authorized).unwrap(),
            b"ID3LINUXRETRY"
        );
        assert!(
            verify_authorized_external_audio(&hidden_audio, &sessions_dir, &authorized).is_err()
        );
        assert!(read_external_audio_bytes(&hidden_audio, &sessions_dir, &authorized).is_err());
    }

    #[test]
    fn pdf_worker_semaphore_caps_concurrency_at_two() {
        let sem = pdf_worker_semaphore();
        let p1 = sem.try_acquire().unwrap();
        let p2 = sem.try_acquire().unwrap();
        assert!(sem.try_acquire().is_err());
        drop(p1);
        let p3 = sem.try_acquire().unwrap();
        assert!(sem.try_acquire().is_err());
        drop(p2);
        drop(p3);
    }

    #[test]
    fn build_preview_tts_request_forwards_explicit_gemini_model_override() {
        let flash_req = build_preview_tts_request(
            "gemini-lite",
            " Kore ",
            "en-tr".to_string(),
            Some(" gemini-3.8-flash-tts ".to_string()),
        );
        assert_eq!(flash_req.engine, "gemini-flash");
        assert_eq!(flash_req.model.as_deref(), Some("gemini-3.8-flash-tts"));
        assert_eq!(flash_req.voice.as_deref(), Some("Kore"));

        let preview_req = build_preview_tts_request(
            "gemini-lite",
            "Puck",
            "tr-en".to_string(),
            Some("gemini-2.5-flash-preview-tts".to_string()),
        );
        assert_eq!(preview_req.engine, "gemini-lite");
        assert_eq!(
            preview_req.model.as_deref(),
            Some("gemini-2.5-flash-preview-tts")
        );
        assert_eq!(preview_req.voice.as_deref(), Some("Puck"));

        let blank_model_req = build_preview_tts_request(
            "edge",
            "en-US-AriaNeural",
            "en-tr".to_string(),
            Some("   ".to_string()),
        );
        assert_eq!(blank_model_req.engine, "edge");
        assert_eq!(blank_model_req.model, None);
    }

    #[test]
    fn archived_original_audio_stays_authorized_after_output_dir_change() {
        let dir = tempdir().unwrap();
        let old_sessions = dir.path().join("old_sessions");
        let new_sessions = dir.path().join("new_sessions");
        let session_dir = old_sessions.join("briefing_deneme-01");
        fs::create_dir_all(&session_dir).unwrap();
        fs::create_dir_all(&new_sessions).unwrap();

        let original_audio = session_dir.join("original.mp3");
        let mix_audio = session_dir.join("mix.wav");
        fs::write(&original_audio, b"ID3ORIG").unwrap();
        fs::write(&mix_audio, b"RIFFMIX").unwrap();

        let authorized = AuthorizedPaths::new();
        let roots = [old_sessions.as_path()];
        let resolved_orig = resolve_scoped_binary_path(&original_audio, &roots).unwrap();
        maybe_authorize_archived_original_audio(&resolved_orig, &old_sessions, &authorized);
        let resolved_mix = resolve_scoped_binary_path(&mix_audio, &roots).unwrap();
        maybe_authorize_archived_original_audio(&resolved_mix, &old_sessions, &authorized);

        assert!(
            verify_authorized_external_audio(&original_audio, &new_sessions, &authorized).is_ok()
        );
        assert!(verify_authorized_external_audio(&mix_audio, &new_sessions, &authorized).is_err());
    }

    #[test]
    fn archived_original_audio_in_linux_dot_local_recordings_stays_authorized_after_output_dir_change(
    ) {
        use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
        use base64::Engine;

        let dir = tempdir().unwrap();
        let old_sessions = dir
            .path()
            .join(".local")
            .join("share")
            .join("app.kabin.studio")
            .join("recordings");
        let archived_session = old_sessions.join("deneme-01");
        let new_sessions = dir.path().join("custom_output_dir");
        let cache_dir = dir.path().join("tts_cache");
        fs::create_dir_all(&archived_session).unwrap();
        fs::create_dir_all(&new_sessions).unwrap();
        fs::create_dir_all(&cache_dir).unwrap();

        let original_audio = archived_session.join("original.mp3");
        let mix_audio = archived_session.join("mix.wav");
        fs::write(&original_audio, b"ID3LINUXFALLBACKORIG").unwrap();
        fs::write(&mix_audio, b"RIFFMIX").unwrap();

        let authorized = AuthorizedPaths::new();
        let roots = [old_sessions.as_path()];
        let resolved_orig = resolve_scoped_binary_path(&original_audio, &roots).unwrap();
        maybe_authorize_archived_original_audio(&resolved_orig, &old_sessions, &authorized);
        let resolved_mix = resolve_scoped_binary_path(&mix_audio, &roots).unwrap();
        maybe_authorize_archived_original_audio(&resolved_mix, &old_sessions, &authorized);

        assert!(authorized.is_archived_audio_authorized(&resolved_orig));
        assert!(!authorized.is_file_authorized(&resolved_orig));
        assert!(!authorized.is_archived_audio_authorized(&resolved_mix));

        let verified =
            verify_authorized_external_audio(&original_audio, &new_sessions, &authorized).unwrap();
        let verified_stripped = crate::storage::strip_windows_verbatim_prefix(&verified);
        assert_eq!(
            read_external_audio_bytes(&verified_stripped, &new_sessions, &authorized).unwrap(),
            b"ID3LINUXFALLBACKORIG"
        );
        assert!(verify_authorized_external_audio(&mix_audio, &new_sessions, &authorized).is_err());
        assert!(verify_authorized_source_file(&original_audio, &authorized).is_err());

        let retry_payload = SaveSessionPayload {
            source_title: "Linux Fallback Retry".to_string(),
            source_text: "Simultaneous interpreting retry".to_string(),
            language: "en-tr".to_string(),
            speed: "intermediate".to_string(),
            tone: "formal".to_string(),
            engine_used: "external".to_string(),
            tts_audio_path: format_path_for_opener(&verified),
            clean_wav_base64: BASE64_STANDARD.encode(b"RIFFCLEAN"),
            mix_wav_base64: BASE64_STANDARD.encode(b"RIFFMIX"),
            original_gain: 0.3,
            translation_gain: 0.8,
            sync_offset_ms: 0,
            normalize: true,
            stereo_split: false,
            duration_sec: 15.0,
            peek_stats: None,
            voice: None,
            chunks: None,
        };

        let saved = sessions::save_session_with_auth(
            &new_sessions,
            &cache_dir,
            retry_payload,
            |candidate| {
                if candidate == verified && authorized.is_archived_audio_authorized(candidate) {
                    sessions::ExternalAudioAuth::ArchivedOriginal
                } else {
                    sessions::ExternalAudioAuth::Denied
                }
            },
        )
        .unwrap();
        assert_eq!(
            fs::read(&saved.original_audio_path).unwrap(),
            b"ID3LINUXFALLBACKORIG"
        );
    }
}
