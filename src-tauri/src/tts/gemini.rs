use crate::models::TextChunkMeta;
use crate::tts::wav::{
    concat_pcm16_with_pause, extract_wav_pcm, parse_pcm_sample_rate, pcm16_mono_to_wav,
    DEFAULT_PCM_SAMPLE_RATE,
};
use crate::tts::{ChunkTiming, SynthesizedAudio, TtsSynthError};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

const DEFAULT_GEMINI_MODEL: &str = "gemini-3.8-flash-lite-tts";
const DEFAULT_GEMINI_VOICE: &str = "Kore";
const CHUNK_PAUSE_MS: u32 = 350;
const INTER_CHUNK_DELAY_MS: u64 = 400;

pub fn language_code_for(language: &str) -> &'static str {
    match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => "tr-TR",
        _ => "en-US",
    }
}

pub fn build_gemini_style(language: &str, speed: &str, tone: &str) -> String {
    let accent_cue = match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => "natural Istanbul Turkish accent, clear articulation",
        _ => "natural General American English accent, clear articulation",
    };

    let pace_cue = match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "speaking slowly and deliberately with clear pauses",
        "intermediate" => "steady, measured conference pace",
        "conversational" => "natural brisk conversational pace",
        "fast" => "speaking rapidly and energetically with minimal pauses",
        _ => "steady natural pace",
    };

    let tone_normalized: String = tone
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    let tone_cue = match tone_normalized.to_ascii_lowercase().as_str() {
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
        _ => tone_normalized,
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

pub async fn synthesize_gemini(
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

    if chunks.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "No text chunks provided for Gemini synthesis.".to_string(),
        ));
    }

    let effective_model = if model.trim().is_empty() {
        DEFAULT_GEMINI_MODEL
    } else {
        model.trim()
    };

    let effective_voice = if voice.trim().is_empty() {
        DEFAULT_GEMINI_VOICE
    } else {
        voice.trim()
    };

    let endpoint = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{effective_model}:generateContent"
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| TtsSynthError::ProviderError(format!("Failed to build HTTP client: {e}")))?;

    let mut pcm_segments: Vec<Vec<u8>> = Vec::with_capacity(chunks.len());
    let mut segment_chunk_indices: Vec<usize> = Vec::with_capacity(chunks.len());
    let mut detected_sample_rate = DEFAULT_PCM_SAMPLE_RATE;

    for (idx, chunk) in chunks.iter().enumerate() {
        let trimmed = chunk.text.trim();
        if trimmed.is_empty() {
            continue;
        }

        let payload = build_gemini_payload(trimmed, effective_voice, language, speed, tone);

        let response = client
            .post(&endpoint)
            .header("x-goog-api-key", key)
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                TtsSynthError::ProviderError(format!("Gemini HTTP request failed: {e}"))
            })?;

        let mut status = response.status();
        let mut body_text = response.text().await.map_err(|e| {
            TtsSynthError::ProviderError(format!("Failed to read Gemini response body: {e}"))
        })?;

        if is_schema_field_rejection(status, &body_text) {
            let fallback_payload = build_minimal_gemini_payload(trimmed, effective_voice);
            let retry_response = client
                .post(&endpoint)
                .header("x-goog-api-key", key)
                .json(&fallback_payload)
                .send()
                .await
                .map_err(|e| {
                    TtsSynthError::ProviderError(format!("Gemini HTTP retry failed: {e}"))
                })?;

            status = retry_response.status();
            body_text = retry_response.text().await.map_err(|e| {
                TtsSynthError::ProviderError(format!("Failed to read Gemini retry response body: {e}"))
            })?;
        }

        if !status.is_success() {
            return Err(classify_http_error(status, &body_text));
        }

        let parsed: GeminiResponse = serde_json::from_str(&body_text).map_err(|e| {
            TtsSynthError::ProviderError(format!("Failed to parse Gemini JSON response: {e}"))
        })?;

        let (chunk_pcm, chunk_rate) = extract_audio_from_response(parsed)?;
        if let Some(rate) = chunk_rate {
            detected_sample_rate = rate;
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

    let chunk_timings = build_gemini_chunk_timings(
        &segment_chunk_indices,
        &pcm_segments,
        detected_sample_rate,
        CHUNK_PAUSE_MS,
    );
    let combined_pcm = concat_pcm16_with_pause(&pcm_segments, detected_sample_rate, CHUNK_PAUSE_MS);
    let wav_bytes = pcm16_mono_to_wav(&combined_pcm, detected_sample_rate);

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

    let summary = format!("HTTP {} ({message})", status.as_u16());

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
            TtsSynthError::ProviderError("Gemini response contained no candidate parts.".to_string())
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
            || (decoded.len() >= 44 && &decoded[0..4] == b"RIFF" && &decoded[8..12] == b"WAVE");

        if looks_like_wav {
            if let Some((pcm, wav_rate)) = extract_wav_pcm(&decoded) {
                chunk_pcm.extend_from_slice(&pcm);
                if wav_rate.is_some() {
                    sample_rate = wav_rate;
                } else {
                    sample_rate = Some(parse_pcm_sample_rate(&mime));
                }
            } else {
                chunk_pcm.extend_from_slice(&decoded);
                sample_rate = Some(parse_pcm_sample_rate(&mime));
            }
        } else {
            chunk_pcm.extend_from_slice(&decoded);
            sample_rate = Some(parse_pcm_sample_rate(&mime));
        }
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
        assert!(style.contains("General American English"));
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
            let val: i16 = if i % 2 == 0 { 8000 } else { -8000 };
            let b = val.to_le_bytes();
            seg0[i * 2] = b[0];
            seg0[i * 2 + 1] = b[1];
        }
        let mut seg1 = vec![0u8; 48_000 * 2];
        for i in 0..48_000 {
            let val: i16 = if i % 2 == 0 { 6000 } else { -6000 };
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
}
