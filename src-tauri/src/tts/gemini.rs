use crate::models::TextChunkMeta;
use crate::tts::wav::{extract_wav_pcm, parse_pcm_sample_rate, DEFAULT_PCM_SAMPLE_RATE};
use crate::tts::{ChunkTiming, SynthesizedAudio, TtsSynthError};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use reqwest::header::HeaderValue;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

const DEFAULT_GEMINI_MODEL: &str = "gemini-3.8-flash-lite-tts";
const DEFAULT_GEMINI_VOICE: &str = "Kore";
const CHUNK_PAUSE_MS: u32 = 350;
const INTER_CHUNK_DELAY_MS: u64 = 400;
const MAX_GEMINI_RESPONSE_BYTES: usize = 50 * 1024 * 1024;
const MAX_GEMINI_WAV_PCM_BYTES: usize = 150 * 1024 * 1024 - 44;

pub fn validate_gemini_model(model: &str) -> Result<&str, TtsSynthError> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_GEMINI_MODEL);
    }
    if trimmed.len() > 128
        || trimmed.contains("..")
        || trimmed.starts_with('.')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(TtsSynthError::ProviderError(format!(
            "Invalid Gemini model identifier: '{trimmed}'"
        )));
    }
    Ok(trimmed)
}

pub fn language_code_for(language: &str) -> &'static str {
    match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => "tr-TR",
        _ => "en-US",
    }
}

fn lowercase_en_turkish_safe(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'İ' => out.push('i'),
            '\u{0307}' => {}
            _ => {
                for lc in ch.to_lowercase() {
                    if lc != '\u{0307}' {
                        out.push(lc);
                    }
                }
            }
        }
    }
    out
}

fn lowercase_tr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'İ' => out.push('i'),
            'I' => out.push('ı'),
            '\u{0307}' => {}
            _ => {
                for lc in ch.to_lowercase() {
                    if lc != '\u{0307}' {
                        out.push(lc);
                    }
                }
            }
        }
    }
    out
}

fn tone_specifies_accent_lower(tone_lower: &str) -> bool {
    const ACCENT_KEYWORDS: &[&str] = &[
        "accent",
        "aksan",
        "british",
        "scottish",
        "irish",
        "welsh",
        "australian",
        "canadian",
        "indian",
        "american",
        "south african",
        "new zealand",
        "nigerian",
        "received pronunciation",
        "oxford",
        "bbc",
        "london",
        "cockney",
        "southern",
        "texas",
        "new york",
        "boston",
        "midwest",
        "french",
        "german",
        "spanish",
        "italian",
        "russian",
        "chinese",
        "japanese",
        "arabic",
        "turkish",
        "istanbul",
        "anatolian",
        "karadeniz",
        "ege",
        "ingiliz",
        "amerikan",
        "avustralya",
        "iskoç",
        "irlanda",
        "hint",
        "fransız",
        "alman",
    ];
    if ACCENT_KEYWORDS.iter().any(|kw| tone_lower.contains(kw)) {
        return true;
    }
    tone_lower
        .split(|c: char| !c.is_alphanumeric())
        .any(|token| matches!(token, "uk" | "us" | "rp"))
}

fn tone_specifies_accent(tone: &str) -> bool {
    let en_lower = lowercase_en_turkish_safe(tone);
    if tone_specifies_accent_lower(&en_lower) {
        return true;
    }
    let tr_lower = lowercase_tr(tone);
    tone_specifies_accent_lower(&tr_lower)
}

pub fn build_gemini_style(language: &str, speed: &str, tone: &str) -> String {
    let pace_cue = match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "speaking slowly and deliberately with clear pauses",
        "intermediate" => "steady, measured conference pace",
        "conversational" => "natural brisk conversational pace",
        "fast" => "speaking rapidly and energetically with minimal pauses",
        _ => "steady natural pace",
    };

    let tone_normalized: String = tone.split_whitespace().collect::<Vec<_>>().join(" ");
    let tone_lower = tone_normalized.to_ascii_lowercase();

    let tone_cue = match tone_lower.as_str() {
        "" | "neutral" => "balanced, professional conference speaker tone".to_string(),
        "diplomatic"
        | "eu-parliament"
        | "parliament"
        | "european parliament"
        | "european parliament speaker" => {
            "diplomatic European Parliament plenary tone, composed, structured, and authoritative"
                .to_string()
        }
        "state-address" | "president" => {
            "formal state address tone, dignified, commanding, and resonant".to_string()
        }
        "executive" | "boss" => {
            "assertive executive briefing tone, direct, confident, and crisp".to_string()
        }
        "broadcast-anchor" => {
            "studio broadcast news anchor tone, crisp diction, poised, and objective".to_string()
        }
        "academic" => {
            "academic conference lecture tone, articulate, analytical, and engaging".to_string()
        }
        "conversational" => {
            "warm, relaxed conversational tone, natural interview cadence".to_string()
        }
        _ => tone_normalized.clone(),
    };

    let has_explicit_accent = tone_specifies_accent(&tone_normalized);
    let accent_cue = match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => {
            if has_explicit_accent {
                "clear articulation"
            } else {
                "natural Istanbul Turkish accent, clear articulation"
            }
        }
        _ => {
            if has_explicit_accent {
                "clear articulation"
            } else {
                "clear natural English articulation"
            }
        }
    };

    format!("{tone_cue}; {pace_cue}; {accent_cue}")
}

pub fn build_gemini_payload(
    text: &str,
    voice: &str,
    language: &str,
    speed: &str,
    tone: &str,
) -> serde_json::Value {
    let style = build_gemini_style(language, speed, tone);
    let language_code = language_code_for(language);

    json!({
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": text,
                        "speechMetadata": {
                            "style": style
                        }
                    }
                ]
            }
        ],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": voice
                    }
                },
                "languageCode": language_code
            }
        }
    })
}

fn build_minimal_gemini_payload(text: &str, voice: &str) -> serde_json::Value {
    json!({
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": text
                    }
                ]
            }
        ],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": voice
                    }
                }
            }
        }
    })
}

fn is_schema_field_rejection(status: StatusCode, body_text: &str) -> bool {
    if status != StatusCode::BAD_REQUEST {
        return false;
    }
    let mentions_field = body_text.contains("speechMetadata")
        || body_text.contains("speech_metadata")
        || body_text.contains("languageCode")
        || body_text.contains("language_code");
    let mentions_rejection = body_text.contains("Unknown name")
        || body_text.contains("Cannot find field")
        || body_text.contains("INVALID_ARGUMENT");
    mentions_field && mentions_rejection
}

#[derive(Deserialize)]
struct GeminiResponse {
    candidates: Option<Vec<GeminiCandidate>>,
}

#[derive(Deserialize)]
struct GeminiCandidate {
    content: Option<GeminiContent>,
}

#[derive(Deserialize)]
struct GeminiContent {
    parts: Option<Vec<GeminiPart>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiPart {
    inline_data: Option<GeminiInlineData>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiInlineData {
    mime_type: Option<String>,
    data: Option<String>,
}

#[derive(Deserialize)]
struct GeminiErrorEnvelope {
    error: Option<GeminiErrorBody>,
}

#[derive(Deserialize)]
struct GeminiErrorBody {
    message: Option<String>,
    status: Option<String>,
}

async fn read_bounded_response_text(
    mut response: reqwest::Response,
    max_bytes: usize,
    context: &str,
) -> Result<String, TtsSynthError> {
    if response
        .content_length()
        .map(|len| len > max_bytes as u64)
        .unwrap_or(false)
    {
        return Err(TtsSynthError::ProviderError(format!(
            "{context}: yanıt boyut sınırını aşıyor (en fazla {} MB).",
            max_bytes / (1024 * 1024)
        )));
    }

    let initial_cap = response
        .content_length()
        .and_then(|len| usize::try_from(len).ok())
        .map(|len| len.min(max_bytes).min(256 * 1024))
        .unwrap_or(0);
    let mut bytes = Vec::with_capacity(initial_cap);

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len().saturating_add(chunk.len()) > max_bytes {
                    return Err(TtsSynthError::ProviderError(format!(
                        "{context}: yanıt boyut sınırını aşıyor (en fazla {} MB).",
                        max_bytes / (1024 * 1024)
                    )));
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => {
                return Err(TtsSynthError::ProviderError(format!("{context}: {e}")));
            }
        }
    }

    String::from_utf8(bytes).map_err(|e| {
        TtsSynthError::ProviderError(format!("{context}: geçersiz UTF-8 yanıtı ({e})"))
    })
}

fn assemble_pcm16_segments_to_wav(
    pcm_segments: Vec<Vec<u8>>,
    sample_rate: u32,
    pause_ms: u32,
) -> Result<Vec<u8>, TtsSynthError> {
    if pcm_segments.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "Gemini produced no audio segments.".to_string(),
        ));
    }

    let pause_samples = ((u64::from(sample_rate) * u64::from(pause_ms)) / 1000) as usize;
    let pause_bytes = pause_samples * 2;
    let segment_count = pcm_segments.len();

    let mut total_audio: usize = 0;
    for seg in &pcm_segments {
        total_audio = total_audio.saturating_add(seg.len() - (seg.len() % 2));
    }
    let total_pauses = pause_bytes.saturating_mul(segment_count.saturating_sub(1));
    let total_pcm_bytes = total_audio.saturating_add(total_pauses);

    if total_pcm_bytes > MAX_GEMINI_WAV_PCM_BYTES {
        return Err(TtsSynthError::ProviderError(
            "Gemini TTS toplam ses boyutu 150 MB güvenlik sınırını aştı; metni daha kısa bölümlere ayırarak tekrar dene."
                .to_string(),
        ));
    }

    let num_channels: u16 = 1;
    let bits_per_sample: u16 = 16;
    let block_align: u16 = num_channels * (bits_per_sample / 8);
    let byte_rate: u32 = sample_rate.saturating_mul(u32::from(block_align));
    let data_size: u32 = u32::try_from(total_pcm_bytes).unwrap_or(u32::MAX);
    let riff_size: u32 = 36u32.saturating_add(data_size);

    let mut wav = Vec::with_capacity(44 + total_pcm_bytes);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&num_channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&bits_per_sample.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());

    let fade_samples = ((u64::from(sample_rate) * 3) / 1000) as usize;
    let multi = segment_count > 1;

    for (idx, seg) in pcm_segments.into_iter().enumerate() {
        if idx > 0 && pause_bytes > 0 {
            wav.resize(wav.len() + pause_bytes, 0);
        }
        let aligned_len = seg.len() - (seg.len() % 2);
        let seg_start = wav.len();
        wav.extend_from_slice(&seg[..aligned_len]);
        drop(seg);

        let seg_samples = aligned_len / 2;
        if multi && fade_samples > 0 && seg_samples >= fade_samples.saturating_mul(4) {
            if idx > 0 {
                for s in 0..fade_samples {
                    let byte_idx = seg_start + s * 2;
                    let val = i16::from_le_bytes([wav[byte_idx], wav[byte_idx + 1]]) as f32;
                    let gain = (s as f32) / (fade_samples as f32);
                    let scaled =
                        (val * gain).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
                    let b = scaled.to_le_bytes();
                    wav[byte_idx] = b[0];
                    wav[byte_idx + 1] = b[1];
                }
            }
            if idx + 1 < segment_count {
                for s in 0..fade_samples {
                    let sample_pos = seg_samples - fade_samples + s;
                    let byte_idx = seg_start + sample_pos * 2;
                    let val = i16::from_le_bytes([wav[byte_idx], wav[byte_idx + 1]]) as f32;
                    let gain = ((fade_samples - 1 - s) as f32) / (fade_samples as f32);
                    let scaled =
                        (val * gain).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
                    let b = scaled.to_le_bytes();
                    wav[byte_idx] = b[0];
                    wav[byte_idx + 1] = b[1];
                }
            }
        }
    }

    Ok(wav)
}

pub async fn synthesize_gemini(
    api_key: &str,
    model: &str,
    voice: &str,
    language: &str,
    speed: &str,
    tone: &str,
    chunks: &[TextChunkMeta],
) -> Result<SynthesizedAudio, TtsSynthError> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| TtsSynthError::ProviderError(format!("Failed to build HTTP client: {e}")))?;
    synthesize_gemini_with_client(
        &client, api_key, model, voice, language, speed, tone, chunks,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn synthesize_gemini_with_client(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    voice: &str,
    language: &str,
    speed: &str,
    tone: &str,
    chunks: &[TextChunkMeta],
) -> Result<SynthesizedAudio, TtsSynthError> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err(TtsSynthError::MissingApiKey(
            "Gemini API key is not configured.".to_string(),
        ));
    }

    let mut api_key_header = HeaderValue::from_str(key).map_err(|_| {
        TtsSynthError::MissingApiKey(
            "Gemini API key contains invalid header characters.".to_string(),
        )
    })?;
    api_key_header.set_sensitive(true);

    if chunks.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "No text chunks provided for Gemini synthesis.".to_string(),
        ));
    }

    let effective_model = validate_gemini_model(model)?;

    let effective_voice = if voice.trim().is_empty() {
        DEFAULT_GEMINI_VOICE
    } else {
        voice.trim()
    };

    let endpoint = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{effective_model}:generateContent"
    );

    let mut pcm_segments: Vec<Vec<u8>> = Vec::with_capacity(chunks.len());
    let mut segment_chunk_indices: Vec<usize> = Vec::with_capacity(chunks.len());
    let mut detected_sample_rate: Option<u32> = None;
    let mut use_minimal_payload = false;
    let mut accumulated_audio_bytes: usize = 0;

    for (idx, chunk) in chunks.iter().enumerate() {
        let trimmed = chunk.text.trim();
        if trimmed.is_empty() {
            continue;
        }

        let payload = if use_minimal_payload {
            build_minimal_gemini_payload(trimmed, effective_voice)
        } else {
            build_gemini_payload(trimmed, effective_voice, language, speed, tone)
        };

        let response = client
            .post(&endpoint)
            .header("x-goog-api-key", api_key_header.clone())
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                TtsSynthError::ProviderError(format!("Gemini HTTP request failed: {e}"))
            })?;

        let mut status = response.status();
        let mut body_text = read_bounded_response_text(
            response,
            MAX_GEMINI_RESPONSE_BYTES,
            "Failed to read Gemini response body",
        )
        .await?;

        if !use_minimal_payload && is_schema_field_rejection(status, &body_text) {
            use_minimal_payload = true;
            let fallback_payload = build_minimal_gemini_payload(trimmed, effective_voice);
            let retry_response = client
                .post(&endpoint)
                .header("x-goog-api-key", api_key_header.clone())
                .json(&fallback_payload)
                .send()
                .await
                .map_err(|e| {
                    TtsSynthError::ProviderError(format!("Gemini HTTP retry failed: {e}"))
                })?;

            status = retry_response.status();
            body_text = read_bounded_response_text(
                retry_response,
                MAX_GEMINI_RESPONSE_BYTES,
                "Failed to read Gemini retry response body",
            )
            .await?;
        }

        if !status.is_success() {
            return Err(classify_http_error(status, &body_text));
        }

        let parsed: GeminiResponse = serde_json::from_str(&body_text).map_err(|e| {
            TtsSynthError::ProviderError(format!("Failed to parse Gemini JSON response: {e}"))
        })?;

        let (mut chunk_pcm, chunk_rate) = extract_audio_from_response(parsed)?;
        let aligned_len = chunk_pcm.len() - (chunk_pcm.len() % 2);
        chunk_pcm.truncate(aligned_len);
        if chunk_pcm.is_empty() {
            return Err(TtsSynthError::ProviderError(
                "Gemini produced an empty PCM audio segment.".to_string(),
            ));
        }

        if let Some(rate) = chunk_rate {
            if let Some(expected_rate) = detected_sample_rate {
                if rate != expected_rate {
                    return Err(TtsSynthError::ProviderError(format!(
                        "Inconsistent sample rate across Gemini chunks: expected {expected_rate} Hz, got {rate} Hz."
                    )));
                }
            } else {
                detected_sample_rate = Some(rate);
            }
        }

        let effective_rate = detected_sample_rate.unwrap_or(DEFAULT_PCM_SAMPLE_RATE);
        let pause_bytes =
            (((u64::from(effective_rate) * u64::from(CHUNK_PAUSE_MS)) / 1000) as usize) * 2;
        accumulated_audio_bytes = accumulated_audio_bytes.saturating_add(chunk_pcm.len());
        let total_with_pauses =
            accumulated_audio_bytes.saturating_add(pause_bytes.saturating_mul(pcm_segments.len()));
        if total_with_pauses > MAX_GEMINI_WAV_PCM_BYTES {
            return Err(TtsSynthError::ProviderError(
                "Gemini TTS toplam ses boyutu 150 MB güvenlik sınırını aştı; metni daha kısa bölümlere ayırarak tekrar dene."
                    .to_string(),
            ));
        }

        pcm_segments.push(chunk_pcm);
        segment_chunk_indices.push(chunk.index);

        if idx + 1 < chunks.len() {
            tokio::time::sleep(Duration::from_millis(INTER_CHUNK_DELAY_MS)).await;
        }
    }

    if pcm_segments.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "Gemini produced no audio segments.".to_string(),
        ));
    }

    let final_sample_rate = detected_sample_rate.unwrap_or(DEFAULT_PCM_SAMPLE_RATE);

    let chunk_timings = build_gemini_chunk_timings(
        &segment_chunk_indices,
        &pcm_segments,
        final_sample_rate,
        CHUNK_PAUSE_MS,
    );
    let wav_bytes =
        assemble_pcm16_segments_to_wav(pcm_segments, final_sample_rate, CHUNK_PAUSE_MS)?;

    Ok(SynthesizedAudio {
        bytes: wav_bytes,
        mime_type: "audio/wav".to_string(),
        extension: "wav".to_string(),
        chunk_timings,
    })
}

fn detect_pcm16_speech_bounds(pcm: &[u8], sample_rate: u32) -> Option<(f64, f64)> {
    let total_samples = pcm.len() / 2;
    if total_samples == 0 || sample_rate == 0 {
        return None;
    }

    let window_samples = ((sample_rate as usize) / 50).max(1);
    let threshold = 0.008_f64;
    let mut first_active: Option<usize> = None;
    let mut last_active: Option<usize> = None;

    let mut offset = 0usize;
    let mut window_idx = 0usize;
    while offset < total_samples {
        let end = (offset + window_samples).min(total_samples);
        let count = end - offset;
        let mut sum_sq = 0.0_f64;

        for s_idx in offset..end {
            let byte_idx = s_idx * 2;
            let sample = i16::from_le_bytes([pcm[byte_idx], pcm[byte_idx + 1]]) as f64 / 32768.0;
            sum_sq += sample * sample;
        }

        let rms = (sum_sq / count as f64).sqrt();
        if rms >= threshold {
            if first_active.is_none() {
                first_active = Some(window_idx);
            }
            last_active = Some(window_idx);
        }

        offset = end;
        window_idx += 1;
    }

    let (first_win, last_win) = (first_active?, last_active?);
    let start_sample = first_win * window_samples;
    let end_sample = ((last_win + 1) * window_samples).min(total_samples);
    let sr = sample_rate as f64;

    Some((start_sample as f64 / sr, end_sample as f64 / sr))
}

pub fn build_gemini_chunk_timings(
    chunk_indices: &[usize],
    pcm_segments: &[Vec<u8>],
    sample_rate: u32,
    pause_ms: u32,
) -> Vec<ChunkTiming> {
    if sample_rate == 0 {
        return Vec::new();
    }

    let sr = sample_rate as f64;
    let pause_samples = ((sample_rate as u64 * pause_ms as u64) / 1000) as usize;
    let pause_sec = pause_samples as f64 / sr;
    let mut cursor_sec = 0.0_f64;
    let mut timings = Vec::with_capacity(pcm_segments.len());

    for (pos, (&chunk_index, pcm)) in chunk_indices.iter().zip(pcm_segments.iter()).enumerate() {
        let samples = pcm.len() / 2;
        let duration_sec = samples as f64 / sr;
        let bounds = detect_pcm16_speech_bounds(pcm, sample_rate);
        let speech_start_sec = bounds.map(|(s, _)| cursor_sec + s);
        let speech_end_sec = bounds.map(|(_, e)| cursor_sec + e);

        timings.push(ChunkTiming {
            chunk_index,
            start_sec: cursor_sec,
            duration_sec,
            speech_start_sec,
            speech_end_sec,
            word_timings: None,
        });

        cursor_sec += duration_sec;
        if pos + 1 < pcm_segments.len() {
            cursor_sec += pause_sec;
        }
    }

    timings
}

fn truncate_error_text(raw: &str, max_chars: usize) -> String {
    let compact = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = compact.chars();
    let truncated: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{truncated}…")
    } else {
        truncated
    }
}

fn classify_http_error(status: StatusCode, body_text: &str) -> TtsSynthError {
    let (message, api_status) = serde_json::from_str::<GeminiErrorEnvelope>(body_text)
        .ok()
        .and_then(|env| env.error)
        .map(|err| {
            (
                err.message.unwrap_or_else(|| body_text.to_string()),
                err.status.unwrap_or_default(),
            )
        })
        .unwrap_or_else(|| (body_text.to_string(), String::new()));

    let display_message = truncate_error_text(&message, 160);
    let summary = format!("HTTP {} ({display_message})", status.as_u16());

    if status == StatusCode::TOO_MANY_REQUESTS || api_status == "RESOURCE_EXHAUSTED" {
        TtsSynthError::RateLimited(summary)
    } else if status == StatusCode::UNAUTHORIZED
        || status == StatusCode::FORBIDDEN
        || message.contains("API_KEY_INVALID")
        || message.contains("API key not valid")
    {
        TtsSynthError::MissingApiKey(summary)
    } else {
        TtsSynthError::ProviderError(summary)
    }
}

fn extract_audio_from_response(
    response: GeminiResponse,
) -> Result<(Vec<u8>, Option<u32>), TtsSynthError> {
    let parts = response
        .candidates
        .and_then(|mut c| c.drain(..).next())
        .and_then(|c| c.content)
        .and_then(|c| c.parts)
        .ok_or_else(|| {
            TtsSynthError::ProviderError(
                "Gemini response contained no candidate parts.".to_string(),
            )
        })?;

    let mut chunk_pcm = Vec::new();
    let mut sample_rate = None;

    for part in parts {
        let Some(inline) = part.inline_data else {
            continue;
        };
        let Some(data_b64) = inline.data else {
            continue;
        };

        let compact_b64: String = data_b64.chars().filter(|c| !c.is_whitespace()).collect();
        let decoded = STANDARD.decode(&compact_b64).map_err(|e| {
            TtsSynthError::ProviderError(format!("Failed to decode Gemini base64 audio: {e}"))
        })?;

        if decoded.is_empty() {
            continue;
        }

        let mime = inline
            .mime_type
            .as_deref()
            .unwrap_or("audio/pcm;rate=24000")
            .to_ascii_lowercase();

        let looks_like_wav = mime.starts_with("audio/wav")
            || mime.starts_with("audio/x-wav")
            || (decoded.len() >= 12 && &decoded[0..4] == b"RIFF" && &decoded[8..12] == b"WAVE");

        let (part_pcm, part_rate) = if looks_like_wav {
            let (pcm, wav_rate) = extract_wav_pcm(&decoded).ok_or_else(|| {
                TtsSynthError::ProviderError(
                    "Gemini returned malformed or unsupported WAV audio.".to_string(),
                )
            })?;
            let rate = wav_rate.unwrap_or_else(|| parse_pcm_sample_rate(&mime));
            (pcm, rate)
        } else if mime.starts_with("audio/pcm")
            || mime.starts_with("audio/l16")
            || mime.starts_with("audio/raw")
        {
            let aligned_len = decoded.len() - (decoded.len() % 2);
            (
                decoded[..aligned_len].to_vec(),
                parse_pcm_sample_rate(&mime),
            )
        } else {
            return Err(TtsSynthError::ProviderError(format!(
                "Gemini returned unsupported audio MIME type: '{mime}'"
            )));
        };

        if let Some(expected) = sample_rate {
            if part_rate != expected {
                return Err(TtsSynthError::ProviderError(format!(
                    "Inconsistent sample rate across Gemini audio parts: expected {expected} Hz, got {part_rate} Hz."
                )));
            }
        } else {
            sample_rate = Some(part_rate);
        }

        let aligned_len = part_pcm.len() - (part_pcm.len() % 2);
        chunk_pcm.extend_from_slice(&part_pcm[..aligned_len]);
    }

    if chunk_pcm.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "Gemini response contained no audio inlineData.".to_string(),
        ));
    }

    Ok((chunk_pcm, sample_rate))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts::wav::{concat_pcm16_with_pause, pcm16_mono_to_wav};

    #[test]
    fn payload_keeps_english_transcript_verbatim_and_isolates_style() {
        let transcript = "Ladies and gentlemen, welcome to the plenary session.";
        let payload = build_gemini_payload(transcript, "Kore", "en-tr", "fast", "diplomatic");

        let part = &payload["contents"][0]["parts"][0];
        let spoken_text = part["text"].as_str().unwrap();
        let style = part["speechMetadata"]["style"].as_str().unwrap();

        assert_eq!(spoken_text, transcript);
        assert!(!spoken_text.contains("Transcript"));
        assert!(!spoken_text.contains("voice actor"));
        assert!(!spoken_text.contains("verbatim"));
        assert!(!spoken_text.contains("Pace:"));
        assert!(style.contains("clear natural English articulation"));
        assert!(!style.contains("General American English"));
        assert!(style.contains("rapidly"));
        assert!(style.contains("diplomatic"));
        assert_eq!(
            payload["generationConfig"]["speechConfig"]["languageCode"].as_str(),
            Some("en-US")
        );
        assert_eq!(
            payload["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]
                ["voiceName"]
                .as_str(),
            Some("Kore")
        );
    }

    #[test]
    fn payload_supports_turkish_locale_and_custom_tone_without_prompt_leak() {
        let transcript = "Sayın delegeler, bugünkü oturumu açıyorum.";
        let payload = build_gemini_payload(
            transcript,
            "Puck",
            "tr-en",
            "beginner",
            "calm military briefing officer",
        );

        let part = &payload["contents"][0]["parts"][0];
        let spoken_text = part["text"].as_str().unwrap();
        let style = part["speechMetadata"]["style"].as_str().unwrap();

        assert_eq!(spoken_text, transcript);
        assert!(!spoken_text.contains("Istanbul Turkish"));
        assert!(!spoken_text.contains("briefing officer"));
        assert!(style.contains("Istanbul Turkish"));
        assert!(style.contains("slowly"));
        assert!(style.contains("calm military briefing officer"));
        assert_eq!(
            payload["generationConfig"]["speechConfig"]["languageCode"].as_str(),
            Some("tr-TR")
        );
    }

    #[test]
    fn style_maps_all_modern_studio_profiles() {
        let cases = [
            ("diplomatic", "diplomatic European Parliament"),
            ("state-address", "formal state address"),
            ("executive", "executive briefing"),
            ("broadcast-anchor", "broadcast news anchor"),
            ("academic", "academic conference lecture"),
            ("conversational", "relaxed conversational"),
        ];

        for (tone_id, expected_fragment) in cases {
            let style = build_gemini_style("en-tr", "intermediate", tone_id);
            assert!(
                style.contains(expected_fragment),
                "tone '{tone_id}' produced unexpected style: {style}"
            );
            assert!(!style.contains("Read ONLY"));
            assert!(!style.contains("Transcript:"));
        }
    }

    #[test]
    fn minimal_fallback_keeps_text_verbatim_and_detects_schema_rejection() {
        let transcript = "Short test utterance.";
        let minimal = build_minimal_gemini_payload(transcript, "Kore");
        assert_eq!(
            minimal["contents"][0]["parts"][0]["text"].as_str(),
            Some(transcript)
        );
        assert!(minimal["contents"][0]["parts"][0]["speechMetadata"].is_null());
        assert!(minimal["generationConfig"]["speechConfig"]["languageCode"].is_null());

        assert!(is_schema_field_rejection(
            StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"Invalid JSON payload received. Unknown name \"speechMetadata\" at 'contents[0].parts[0]': Cannot find field.","status":"INVALID_ARGUMENT"}}"#
        ));
        assert!(!is_schema_field_rejection(
            StatusCode::TOO_MANY_REQUESTS,
            r#"{"error":{"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}"#
        ));
    }

    #[test]
    fn classifies_rate_limit_and_auth_errors() {
        let rl = classify_http_error(
            StatusCode::TOO_MANY_REQUESTS,
            r#"{"error":{"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}"#,
        );
        assert!(matches!(rl, TtsSynthError::RateLimited(_)));

        let auth = classify_http_error(
            StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"Invalid key","status":"UNAUTHENTICATED"}}"#,
        );
        assert!(matches!(auth, TtsSynthError::MissingApiKey(_)));
    }

    #[test]
    fn extracts_raw_pcm_and_wav_from_gemini_response() {
        let raw_pcm = vec![1u8, 2, 3, 4];
        let b64 = STANDARD.encode(&raw_pcm);
        let resp: GeminiResponse = serde_json::from_value(json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/pcm;rate=24000",
                            "data": b64
                        }
                    }]
                }
            }]
        }))
        .unwrap();

        let (pcm, rate) = extract_audio_from_response(resp).unwrap();
        assert_eq!(pcm, raw_pcm);
        assert_eq!(rate, Some(24_000));

        let wav_bytes = pcm16_mono_to_wav(&raw_pcm, 16_000);
        let wav_b64 = STANDARD.encode(&wav_bytes);
        let wav_resp: GeminiResponse = serde_json::from_value(json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/wav",
                            "data": wav_b64
                        }
                    }]
                }
            }]
        }))
        .unwrap();

        let (stripped_pcm, wav_rate) = extract_audio_from_response(wav_resp).unwrap();
        assert_eq!(stripped_pcm, raw_pcm);
        assert_eq!(wav_rate, Some(16_000));
    }

    #[test]
    fn builds_exact_gemini_chunk_timings_with_pause_and_speech_bounds() {
        let sr = 24_000u32;
        let mut seg0 = vec![0u8; 24_000 * 2];
        for i in 4_800..19_200 {
            let val: i16 = if (i & 1) == 0 { 8000 } else { -8000 };
            let b = val.to_le_bytes();
            seg0[i * 2] = b[0];
            seg0[i * 2 + 1] = b[1];
        }
        let mut seg1 = vec![0u8; 48_000 * 2];
        for i in 0..48_000 {
            let val: i16 = if (i & 1) == 0 { 6000 } else { -6000 };
            let b = val.to_le_bytes();
            seg1[i * 2] = b[0];
            seg1[i * 2 + 1] = b[1];
        }

        let timings = build_gemini_chunk_timings(&[0, 1], &[seg0, seg1], sr, 350);
        assert_eq!(timings.len(), 2);

        assert!((timings[0].start_sec - 0.0).abs() < 1e-6);
        assert!((timings[0].duration_sec - 1.0).abs() < 1e-6);
        assert!((timings[0].speech_start_sec.unwrap() - 0.2).abs() < 0.03);
        assert!((timings[0].speech_end_sec.unwrap() - 0.8).abs() < 0.03);

        assert!((timings[1].start_sec - 1.35).abs() < 1e-6);
        assert!((timings[1].duration_sec - 2.0).abs() < 1e-6);
        assert!((timings[1].speech_start_sec.unwrap() - 1.35).abs() < 0.03);
        assert!((timings[1].speech_end_sec.unwrap() - 3.35).abs() < 0.03);
    }

    #[test]
    fn style_does_not_force_general_american_when_custom_accent_or_tone_supplied() {
        let british = build_gemini_style("en-tr", "intermediate", "British RP diplomat");
        assert!(british.contains("British RP diplomat"));
        assert!(!british.contains("General American English"));

        let australian = build_gemini_style("en-tr", "conversational", "Australian podcast host");
        assert!(australian.contains("Australian podcast host"));
        assert!(!australian.contains("General American English"));
    }

    #[test]
    fn extract_audio_enforces_even_pcm_alignment_and_rejects_malformed_wav() {
        let odd_pcm = vec![1u8, 2, 3, 4, 5];
        let resp: GeminiResponse = serde_json::from_value(json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/pcm;rate=24000",
                            "data": STANDARD.encode(&odd_pcm)
                        }
                    }]
                }
            }]
        }))
        .unwrap();
        let (pcm, rate) = extract_audio_from_response(resp).unwrap();
        assert_eq!(pcm.len() % 2, 0);
        assert_eq!(pcm, vec![1u8, 2, 3, 4]);
        assert_eq!(rate, Some(24_000));

        let bad_wav_bytes = vec![
            0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        let bad_wav_resp: GeminiResponse = serde_json::from_value(json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/wav",
                            "data": STANDARD.encode(&bad_wav_bytes)
                        }
                    }]
                }
            }]
        }))
        .unwrap();
        assert!(extract_audio_from_response(bad_wav_resp).is_err());
    }

    #[test]
    fn validate_gemini_model_accepts_safe_names_and_rejects_url_injection() {
        assert_eq!(validate_gemini_model("").unwrap(), DEFAULT_GEMINI_MODEL);
        assert_eq!(
            validate_gemini_model("  gemini-3.8-flash-lite-tts ").unwrap(),
            "gemini-3.8-flash-lite-tts"
        );
        assert_eq!(
            validate_gemini_model("gemini-2.5_flash.preview-01").unwrap(),
            "gemini-2.5_flash.preview-01"
        );

        for bad in [
            "../other-endpoint",
            "gemini-flash/v2",
            "gemini-flash?key=leak",
            "gemini-flash#frag",
            "gemini flash",
            ".hidden",
            "a..b",
        ] {
            assert!(
                validate_gemini_model(bad).is_err(),
                "expected model '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn accent_detection_handles_turkish_dotted_and_dotless_i() {
        assert!(tone_specifies_accent("İngiliz diplomat"));
        assert!(tone_specifies_accent("İskoç aksanı"));
        assert!(tone_specifies_accent("İRLANDA aksanı"));
        assert!(tone_specifies_accent("FRANSIZ temsilci"));
        assert!(tone_specifies_accent("IRISH broadcaster"));
        assert!(tone_specifies_accent("Indian delegate"));

        let tr_style = build_gemini_style("tr-en", "intermediate", "İngiliz büyükelçi");
        assert!(!tr_style.contains("Istanbul Turkish"));
    }

    #[test]
    fn rejects_unknown_non_pcm_mime_and_truncates_non_json_http_errors() {
        let resp: GeminiResponse = serde_json::from_value(json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/mpeg",
                            "data": STANDARD.encode(b"\xff\xfb\x90\x00")
                        }
                    }]
                }
            }]
        }))
        .unwrap();
        assert!(extract_audio_from_response(resp).is_err());

        let long_html = "x".repeat(500);
        let err = classify_http_error(StatusCode::BAD_GATEWAY, &long_html);
        match err {
            TtsSynthError::ProviderError(msg) => {
                assert!(msg.chars().count() < 200);
                assert!(msg.ends_with("…)"));
            }
            other => panic!("expected ProviderError, got {other:?}"),
        }
    }

    #[test]
    fn assemble_pcm16_segments_to_wav_matches_legacy_two_step_output() {
        let mut seg0 = Vec::with_capacity(2_000);
        for i in 0..1_000i16 {
            seg0.extend_from_slice(&(i.saturating_mul(10)).to_le_bytes());
        }
        let mut seg1 = Vec::with_capacity(2_000);
        for i in 0..1_000i16 {
            seg1.extend_from_slice(&((1_000 - i).saturating_mul(10)).to_le_bytes());
        }

        let expected = pcm16_mono_to_wav(
            &concat_pcm16_with_pause(&[seg0.clone(), seg1.clone()], 24_000, CHUNK_PAUSE_MS),
            24_000,
        );
        let actual =
            assemble_pcm16_segments_to_wav(vec![seg0, seg1], 24_000, CHUNK_PAUSE_MS).unwrap();
        assert_eq!(actual, expected);
    }
}
