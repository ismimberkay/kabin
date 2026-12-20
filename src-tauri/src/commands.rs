use std::path::{Path, PathBuf};
use serde::Deserialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::docx_reader;
use crate::models::{
    AppSettings, CacheStats, DailyUsageStats, GenerateTitleRequest, PolishTextRequest,
    PolishTextResult, ProviderInfo, SaveSessionPayload, SessionMetadata, SourceDocument,
    TtsRequest, TtsResult, UpdateCheckResult, UpdateMixPayload,
};
use crate::storage::{cache, sessions, settings, usage};
use crate::tts::provider::{
    ProviderRegistry, TtsSynthesisContext, EDGE_PROVIDER_ID, GEMINI_LITE_PROVIDER_ID,
};
use crate::tts::{self, TtsSynthError};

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
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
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
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if language == "tr-en" {
        if app_settings.default_edge_voice_tr.trim().is_empty() {
            "tr-TR-AhmetNeural".to_string()
        } else {
            app_settings.default_edge_voice_tr.clone()
        }
    } else if app_settings.default_edge_voice_en.trim().is_empty() {
        "en-US-AndrewMultilingualNeural".to_string()
    } else {
        app_settings.default_edge_voice_en.clone()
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

fn write_cached_timings(cache_dir: &Path, key: &str, timings: &[tts::ChunkTiming]) {
    if timings.is_empty() {
        return;
    }
    if std::fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(timings) {
        let _ = std::fs::write(timing_sidecar_path(cache_dir, key), json);
    }
}

async fn synthesize_with_edge_cached(
    registry: &ProviderRegistry,
    config_dir: &Path,
    cache_dir: &Path,
    request: &TtsRequest,
    mut chunks: Vec<crate::models::TextChunkMeta>,
    voice: &str,
    fallback_notice: Option<String>,
) -> Result<TtsResult, String> {
    let key = cache::build_cache_key(
        &request.text,
        &request.language,
        &request.speed,
        "default",
        EDGE_PROVIDER_ID,
        voice,
    );

    if let Some((path, mime_type)) = cache::lookup_cache(cache_dir, &key) {
        if let Some(timings) = read_cached_timings(cache_dir, &key) {
            tts::apply_chunk_timings(&mut chunks, &timings);
        }
        usage::record_cache_hit(config_dir);
        return Ok(TtsResult {
            cache_key: key,
            audio_path: path.to_string_lossy().to_string(),
            mime_type,
            from_cache: true,
            engine_used: EDGE_PROVIDER_ID.to_string(),
            fallback_notice,
            chunks,
        });
    }

    let provider = registry
        .get(EDGE_PROVIDER_ID)
        .ok_or_else(|| "Edge TTS sağlayıcısı kayıtlı değil.".to_string())?;

    let ctx = TtsSynthesisContext {
        api_key: "",
        model: "",
        voice,
        language: &request.language,
        speed: &request.speed,
        tone: "default",
        chunks: &chunks,
    };

    let audio = provider
        .synthesize(&ctx)
        .await
        .map_err(|e| format!("Edge TTS seslendirme başarısız: {e}"))?;

    let saved = cache::write_cache(cache_dir, &key, &audio.extension, &audio.bytes)?;
    tts::apply_chunk_timings(&mut chunks, &audio.chunk_timings);
    write_cached_timings(cache_dir, &key, &audio.chunk_timings);
    usage::record_edge_tts_call(config_dir);

    Ok(TtsResult {
        cache_key: key,
        audio_path: saved.to_string_lossy().to_string(),
        mime_type: audio.mime_type,
        from_cache: false,
        engine_used: EDGE_PROVIDER_ID.to_string(),
        fallback_notice,
        chunks,
    })
}

fn resolve_scoped_binary_path(path: &Path, allowed_roots: &[&Path]) -> Result<PathBuf, String> {
    let canonical_target = std::fs::canonicalize(path)
        .map_err(|e| format!("Ses dosyası okunamadı ({}): {e}", path.display()))?;
    if !canonical_target.is_file() {
        return Err("İstenen yol geçerli bir dosya değil.".to_string());
    }

    for root in allowed_roots {
        if let Ok(canonical_root) = std::fs::canonicalize(root) {
            if canonical_target.starts_with(&canonical_root) && canonical_target != canonical_root {
                return Ok(canonical_target);
            }
        }
    }

    Err("Erişim reddedildi: yalnızca uygulama önbellek ve oturum klasörlerindeki ses dosyaları okunabilir.".to_string())
}

fn resolve_scoped_explorer_dir(path: &Path, allowed_roots: &[&Path]) -> Result<PathBuf, String> {
    let canonical_target = std::fs::canonicalize(path)
        .map_err(|e| format!("Klasör bulunamadı ({}): {e}", path.display()))?;
    if !canonical_target.is_dir() {
        return Err("Yalnızca uygulama klasörleri dosya yöneticisinde açılabilir.".to_string());
    }

    for root in allowed_roots {
        if let Ok(canonical_root) = std::fs::canonicalize(root) {
            if canonical_target == canonical_root || canonical_target.starts_with(&canonical_root) {
                return Ok(canonical_target);
            }
        }
    }

    Err("Erişim reddedildi: yalnızca Kabin kayıt ve veri klasörleri açılabilir.".to_string())
}

#[cfg(target_os = "windows")]
fn format_path_for_opener(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw.into_owned()
    }
}

#[cfg(not(target_os = "windows"))]
fn format_path_for_opener(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[tauri::command]
pub fn read_source_file(path: String) -> Result<SourceDocument, String> {
    docx_reader::read_source_document(Path::new(&path))
}

#[tauri::command]
pub fn list_tts_providers(
    registry: State<'_, ProviderRegistry>,
) -> Result<Vec<ProviderInfo>, String> {
    Ok(registry.list())
}

async fn prepare_tts_inner(
    app: &AppHandle,
    registry: &ProviderRegistry,
    request: TtsRequest,
) -> Result<TtsResult, String> {
    let trimmed_text = request.text.trim();
    if trimmed_text.is_empty() {
        return Err("Seslendirilecek metin boş olamaz.".to_string());
    }

    let config_dir = resolve_app_data_dir(app)?;
    let cache_dir = resolve_cache_dir(app)?;
    let app_settings = settings::load_settings(&config_dir);
    let mut chunks = tts::chunker::chunk_text(trimmed_text, 3000);

    if chunks.is_empty() {
        return Err("Metin parçalanamadı.".to_string());
    }

    if request.engine == EDGE_PROVIDER_ID {
        let voice = edge_voice_for_language(
            request.voice.as_deref(),
            &request.language,
            &app_settings,
        );
        return synthesize_with_edge_cached(
            registry,
            &config_dir,
            &cache_dir,
            &request,
            chunks,
            &voice,
            None,
        )
        .await;
    }

    let requested_provider = registry.get(&request.engine);
    let provider = requested_provider
        .or_else(|| registry.get(GEMINI_LITE_PROVIDER_ID))
        .ok_or_else(|| format!("Desteklenmeyen TTS sağlayıcısı: {}", request.engine))?;
    let provider_info = provider.info();

    let model = match request.model.as_deref().map(str::trim) {
        Some(m) if !m.is_empty() => m.to_string(),
        _ => match requested_provider.and_then(|p| p.info().default_model) {
            Some(default_model) => default_model,
            None => app_settings.default_gemini_model.clone(),
        },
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

    if let Some((path, mime_type)) = cache::lookup_cache(&cache_dir, &cache_key) {
        if let Some(timings) = read_cached_timings(&cache_dir, &cache_key) {
            tts::apply_chunk_timings(&mut chunks, &timings);
        }
        usage::record_cache_hit(&config_dir);
        return Ok(TtsResult {
            cache_key,
            audio_path: path.to_string_lossy().to_string(),
            mime_type,
            from_cache: true,
            engine_used: request.engine.clone(),
            fallback_notice: None,
            chunks,
        });
    }

    let api_key = app_settings.gemini_api_key.trim();
    if provider_info.requires_api_key && api_key.is_empty() {
        let edge_voice = edge_voice_for_language(None, &request.language, &app_settings);
        return synthesize_with_edge_cached(
            registry,
            &config_dir,
            &cache_dir,
            &request,
            chunks,
            &edge_voice,
            Some(
                "Gemini API anahtarı kayıtlı değil; anahtarsız Edge TTS kullanıldı (özel karakter tonları uygulanmaz)."
                    .to_string(),
            ),
        )
        .await;
    }

    let synthesis_result = {
        let ctx = TtsSynthesisContext {
            api_key,
            model: &model,
            voice: &voice,
            language: &request.language,
            speed: &request.speed,
            tone: &request.tone,
            chunks: &chunks,
        };
        provider.synthesize(&ctx).await
    };

    match synthesis_result {
        Ok(audio) => {
            let saved = cache::write_cache(&cache_dir, &cache_key, &audio.extension, &audio.bytes)?;
            tts::apply_chunk_timings(&mut chunks, &audio.chunk_timings);
            write_cached_timings(&cache_dir, &cache_key, &audio.chunk_timings);
            usage::record_gemini_tts_call(&config_dir);
            Ok(TtsResult {
                cache_key,
                audio_path: saved.to_string_lossy().to_string(),
                mime_type: audio.mime_type,
                from_cache: false,
                engine_used: request.engine.clone(),
                fallback_notice: None,
                chunks,
            })
        }
        Err(TtsSynthError::RateLimited(_)) => {
            usage::record_gemini_rate_limited(&config_dir);
            let edge_voice = edge_voice_for_language(None, &request.language, &app_settings);
            synthesize_with_edge_cached(
                registry,
                &config_dir,
                &cache_dir,
                &request,
                chunks,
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
    registry: State<'_, ProviderRegistry>,
    request: TtsRequest,
) -> Result<TtsResult, String> {
    prepare_tts_inner(&app, registry.inner(), request).await
}

#[tauri::command]
pub async fn preview_voice(
    app: AppHandle,
    registry: State<'_, ProviderRegistry>,
    engine: String,
    voice: String,
    language: String,
) -> Result<TtsResult, String> {
    let normalized_engine = engine.trim().to_string();
    if normalized_engine != "edge" {
        let config_dir = resolve_app_data_dir(&app)?;
        let app_settings = settings::load_settings(&config_dir);
        if app_settings.gemini_api_key.trim().is_empty() {
            return Err("Gemini seslerini önizlemek için önce API anahtarını gir.".to_string());
        }
    }

    let sample_text = if language == "tr-en" {
        "Günaydın, simultane çeviri kabinine hoş geldin."
    } else {
        "Good morning, welcome to the simultaneous interpreting booth."
    };

    let trimmed_voice = voice.trim();
    let request = TtsRequest {
        text: sample_text.to_string(),
        language,
        speed: "intermediate".to_string(),
        tone: "diplomatic".to_string(),
        engine: normalized_engine,
        model: None,
        voice: if trimmed_voice.is_empty() {
            None
        } else {
            Some(trimmed_voice.to_string())
        },
    };

    prepare_tts_inner(&app, registry.inner(), request).await
}

#[tauri::command]
pub fn read_binary_file(app: AppHandle, path: String) -> Result<tauri::ipc::Response, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let cache_dir = resolve_cache_dir(&app)?;
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    let allowed = [cache_dir.as_path(), sessions_dir.as_path()];
    let verified = resolve_scoped_binary_path(Path::new(&path), &allowed)?;
    let bytes = std::fs::read(&verified)
        .map_err(|e| format!("Ses dosyası okunamadı ({}): {e}", verified.display()))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn get_cache_stats(app: AppHandle) -> Result<CacheStats, String> {
    let cache_dir = resolve_cache_dir(&app)?;
    cache::get_cache_stats(&cache_dir)
}

#[tauri::command]
pub fn clear_tts_cache(app: AppHandle) -> Result<CacheStats, String> {
    let cache_dir = resolve_cache_dir(&app)?;
    cache::clear_cache(&cache_dir)
}

#[tauri::command]
pub fn save_session(
    app: AppHandle,
    payload: SaveSessionPayload,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let cache_dir = resolve_cache_dir(&app)?;
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::save_session(&sessions_dir, &cache_dir, payload)
}

#[tauri::command]
pub fn update_session_mix(
    app: AppHandle,
    payload: UpdateMixPayload,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::update_session_mix(&sessions_dir, payload)
}

#[tauri::command]
pub fn save_session_mix_settings(
    app: AppHandle,
    payload: SaveMixSettingsPayload,
) -> Result<SessionMetadata, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::update_session_mix_settings(
        &sessions_dir,
        &payload.session_id,
        payload.original_gain,
        payload.translation_gain,
        payload.sync_offset_ms,
        payload.normalize,
        payload.stereo_split,
    )
}

#[tauri::command]
pub fn save_session_mp3(
    app: AppHandle,
    session_id: String,
    file_name: String,
    mp3_base64: String,
) -> Result<String, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::save_session_mp3(&sessions_dir, &session_id, &file_name, &mp3_base64)
}

#[tauri::command]
pub fn list_sessions(app: AppHandle) -> Result<Vec<SessionMetadata>, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::list_sessions(&sessions_dir)
}

#[tauri::command]
pub fn trash_session(app: AppHandle, session_id: String) -> Result<Vec<SessionMetadata>, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    sessions::trash_session(&sessions_dir, &session_id)
}

#[tauri::command]
pub async fn check_for_updates(
    http_client: State<'_, reqwest::Client>,
) -> Result<UpdateCheckResult, String> {
    Ok(crate::updater::check_for_updates_with_client(
        http_client.inner(),
        env!("CARGO_PKG_VERSION"),
        None,
    )
    .await)
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    Ok(settings::load_settings(&config_dir).redacted_for_ui())
}

#[tauri::command]
pub fn save_settings(app: AppHandle, mut settings: AppSettings) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    settings.gemini_api_key = String::new();
    let saved = crate::storage::settings::save_settings(&config_dir, &settings)?;
    Ok(saved.redacted_for_ui())
}

#[tauri::command]
pub fn set_gemini_api_key(app: AppHandle, api_key: String) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let saved = settings::set_gemini_api_key(&config_dir, &api_key)?;
    Ok(saved.redacted_for_ui())
}

#[tauri::command]
pub fn clear_gemini_api_key(app: AppHandle) -> Result<AppSettings, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    let cleared = settings::clear_gemini_api_key(&config_dir)?;
    Ok(cleared.redacted_for_ui())
}

#[tauri::command]
pub fn open_path_in_explorer(app: AppHandle, path: String) -> Result<(), String> {
    let app_data_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&app_data_dir);
    let cache_dir = resolve_cache_dir(&app)?;
    let sessions_dir = resolve_sessions_dir(&app, &app_settings)?;
    let allowed = [
        sessions_dir.as_path(),
        cache_dir.as_path(),
        app_data_dir.as_path(),
    ];
    let verified = resolve_scoped_explorer_dir(Path::new(&path), &allowed)?;
    app.opener()
        .open_path(format_path_for_opener(&verified), None::<&str>)
        .map_err(|e| format!("Klasör açılamadı: {e}"))
}

#[tauri::command]
pub fn get_daily_usage(app: AppHandle) -> Result<DailyUsageStats, String> {
    let config_dir = resolve_app_data_dir(&app)?;
    Ok(usage::load_usage(&config_dir))
}

#[tauri::command]
pub async fn polish_speech_text(
    app: AppHandle,
    request: PolishTextRequest,
) -> Result<PolishTextResult, String> {
    let trimmed = request.text.trim();
    if trimmed.is_empty() {
        return Err("Düzenlenecek metin boş olamaz.".to_string());
    }

    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let api_key = app_settings.gemini_api_key.trim();

    if api_key.is_empty() {
        let cleaned = tts::text_polish::polish_speech_local(trimmed);
        return Ok(PolishTextResult {
            text: cleaned,
            mode: "local".to_string(),
            notice: Some(
                "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarınızı girin."
                    .to_string(),
            ),
        });
    }

    match tts::text_polish::polish_speech_gemini(api_key, trimmed, &request.language, &request.tone)
        .await
    {
        Ok(polished) => {
            usage::record_gemini_text_polish_call(&config_dir);
            Ok(PolishTextResult {
                text: polished,
                mode: "gemini".to_string(),
                notice: None,
            })
        }
        Err(reason) => {
            let cleaned = tts::text_polish::polish_speech_local(trimmed);
            Ok(PolishTextResult {
                text: cleaned,
                mode: "local".to_string(),
                notice: Some(format!(
                    "Gemini metin servisi yanıt vermedi ({reason}); temel yerel paragraf ve biçim temizliği uygulandı."
                )),
            })
        }
    }
}

#[tauri::command]
pub async fn generate_speech_title(
    app: AppHandle,
    request: GenerateTitleRequest,
) -> Result<Option<String>, String> {
    let trimmed = request.text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let config_dir = resolve_app_data_dir(&app)?;
    let app_settings = settings::load_settings(&config_dir);
    let api_key = app_settings.gemini_api_key.trim();
    if api_key.is_empty() {
        return Ok(None);
    }

    let title =
        tts::text_polish::generate_speech_title_gemini(api_key, trimmed, &request.language).await?;
    usage::record_gemini_text_polish_call(&config_dir);
    Ok(Some(title))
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
        assert!(resolve_scoped_binary_path(&cache_dir.join("..").join("outside").join("secret.txt"), &roots).is_err());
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
        assert!(resolve_scoped_explorer_dir(&sessions_dir.join("..").join("system"), &roots).is_err());
    }
}
