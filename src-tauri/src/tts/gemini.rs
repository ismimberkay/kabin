use crate::models::TextChunkMeta;
use crate::tts::wav::{
    concat_pcm16_with_pause, extract_wav_pcm, parse_pcm_sample_rate, pcm16_mono_to_wav,
    DEFAULT_PCM_SAMPLE_RATE,
};
use crate::tts::{SynthesizedAudio, TtsSynthError};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash-preview-tts";
const DEFAULT_GEMINI_VOICE: &str = "Kore";
const CHUNK_PAUSE_MS: u32 = 350;
const INTER_CHUNK_DELAY_MS: u64 = 400;

pub fn build_gemini_prompt(text: &str, language: &str, speed: &str, tone: &str) -> String {
    let language_instruction = match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => "Speak in natural, clear Istanbul Turkish with authentic Turkish pronunciation and prosody.",
        _ => "Speak in a natural General American English accent with clear articulation and natural prosody.",
    };

    let speed_instruction = match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "Pace: slow and extra clear (~100 WPM) with deliberate phrasing and clear pauses between clauses.",
        "intermediate" => "Pace: steady and measured (~120 WPM), clear conference delivery.",
        "conversational" => "Pace: natural brisk conversational delivery (~145 WPM).",
        "fast" => "Pace: rapid conference pace (~170 WPM), energetic and continuous with minimal pauses.",
        _ => "Pace: steady and natural (~120 WPM).",
    };

    let tone_trimmed = tone.trim();
    let tone_instruction = match tone_trimmed.to_ascii_lowercase().as_str() {
        "" | "neutral" => "Tone and persona: professional conference speaker, balanced and clear.".to_string(),
        "parliament" | "european parliament" | "european parliament speaker" => {
            "Tone and persona: formal European Parliament plenary speaker — diplomatic, composed, structured, and authoritative.".to_string()
        }
        "president" => {
            "Tone and persona: presidential address — dignified, commanding, resonant, and emphatic.".to_string()
        }
        "boss" => {
            "Tone and persona: assertive executive boss — direct, confident, crisp, and businesslike.".to_string()
        }
        "villager" => {
            "Tone and persona: warm, down-to-earth rural villager — plainspoken, folksy, and unhurried.".to_string()
        }
        "student" => {
            "Tone and persona: earnest university student — lively, engaged, and approachable.".to_string()
        }
        _ => format!("Tone and persona: deliver the speech in the style of {tone_trimmed}."),
    };

    format!(
        "You are a voice actor recording a simultaneous-interpreting practice speech.\n\
         {language_instruction}\n\
         {speed_instruction}\n\
         {tone_instruction}\n\
         Read ONLY the transcript below verbatim. Do not add any introduction, commentary, translation, or extra words.\n\n\
         Transcript:\n\
         {text}"
    )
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
    let mut detected_sample_rate = DEFAULT_PCM_SAMPLE_RATE;

    for (idx, chunk) in chunks.iter().enumerate() {
        let trimmed = chunk.text.trim();
        if trimmed.is_empty() {
            continue;
        }

        let prompt = build_gemini_prompt(trimmed, language, speed, tone);
        let payload = json!({
            "contents": [
                {
                    "parts": [
                        { "text": prompt }
                    ]
                }
            ],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {
                        "prebuiltVoiceConfig": {
                            "voiceName": effective_voice
                        }
                    }
                }
            }
        });

        let response = client
            .post(&endpoint)
            .header("x-goog-api-key", key)
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                TtsSynthError::ProviderError(format!("Gemini HTTP request failed: {e}"))
            })?;

        let status = response.status();
        let body_text = response.text().await.map_err(|e| {
            TtsSynthError::ProviderError(format!("Failed to read Gemini response body: {e}"))
        })?;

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

        if idx + 1 < chunks.len() {
            tokio::time::sleep(Duration::from_millis(INTER_CHUNK_DELAY_MS)).await;
        }
    }

    if pcm_segments.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "Gemini produced no audio segments.".to_string(),
        ));
    }

    let combined_pcm = concat_pcm16_with_pause(&pcm_segments, detected_sample_rate, CHUNK_PAUSE_MS);
    let wav_bytes = pcm16_mono_to_wav(&combined_pcm, detected_sample_rate);

    Ok(SynthesizedAudio {
        bytes: wav_bytes,
        mime_type: "audio/wav".to_string(),
        extension: "wav".to_string(),
    })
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
    fn prompt_reflects_english_speed_and_preset_tone() {
        let prompt = build_gemini_prompt(
            "Ladies and gentlemen.",
            "en-tr",
            "fast",
            "European Parliament speaker",
        );

        assert!(prompt.contains("General American English"));
        assert!(prompt.contains("170 WPM"));
        assert!(prompt.contains("European Parliament"));
        assert!(prompt.contains("verbatim"));
        assert!(prompt.ends_with("Ladies and gentlemen."));
    }

    #[test]
    fn prompt_reflects_turkish_and_custom_tone() {
        let prompt = build_gemini_prompt(
            "Sayın delegeler.",
            "tr-en",
            "beginner",
            "calm military briefing officer",
        );

        assert!(prompt.contains("Istanbul Turkish"));
        assert!(prompt.contains("100 WPM"));
        assert!(prompt.contains("calm military briefing officer"));
        assert!(prompt.ends_with("Sayın delegeler."));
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
}
