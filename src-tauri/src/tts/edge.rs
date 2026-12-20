use crate::models::TextChunkMeta;
use crate::tts::{SynthesizedAudio, TtsSynthError};
use kothok_edge_tts::{EdgeTts, Engine, TtsEvent};

const DEFAULT_EDGE_VOICE_EN: &str = "en-US-AndrewMultilingualNeural";
const DEFAULT_EDGE_VOICE_TR: &str = "tr-TR-AhmetNeural";

pub fn map_speed_to_edge_rate(speed: &str) -> &'static str {
    match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "-22%",
        "intermediate" => "-8%",
        "conversational" => "+6%",
        "fast" => "+22%",
        _ => "+0%",
    }
}

pub async fn synthesize_edge(
    voice: &str,
    language: &str,
    speed: &str,
    chunks: &[TextChunkMeta],
) -> Result<SynthesizedAudio, TtsSynthError> {
    if chunks.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "No text chunks provided for Edge TTS synthesis.".to_string(),
        ));
    }

    kothok_edge_tts::init_tls();

    let is_turkish = language.trim().eq_ignore_ascii_case("tr-en");
    let effective_voice = if voice.trim().is_empty() {
        if is_turkish {
            DEFAULT_EDGE_VOICE_TR
        } else {
            DEFAULT_EDGE_VOICE_EN
        }
    } else {
        voice.trim()
    };

    let lang = resolve_edge_lang(effective_voice, is_turkish);
    let rate = map_speed_to_edge_rate(speed);

    let mut mp3_bytes = Vec::new();
    for chunk in chunks {
        let trimmed = chunk.text.trim();
        if trimmed.is_empty() {
            continue;
        }

        let events = EdgeTts
            .synthesize(trimmed, effective_voice, rate, &lang)
            .await
            .map_err(|err| {
                TtsSynthError::ProviderError(format!(
                    "Edge TTS failed on chunk {}: {err}",
                    chunk.index
                ))
            })?;

        for event in events {
            if let TtsEvent::Audio(frame) = event {
                mp3_bytes.extend_from_slice(&frame);
            }
        }
    }

    if mp3_bytes.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "Edge TTS produced no audio bytes.".to_string(),
        ));
    }

    Ok(SynthesizedAudio {
        bytes: mp3_bytes,
        mime_type: "audio/mpeg".to_string(),
        extension: "mp3".to_string(),
    })
}

fn resolve_edge_lang(voice: &str, is_turkish: bool) -> String {
    let mut parts = voice.split('-');
    if let (Some(lang), Some(region)) = (parts.next(), parts.next()) {
        if lang.len() == 2 && region.len() == 2 {
            return format!("{lang}-{region}");
        }
    }

    if is_turkish {
        "tr-TR".to_string()
    } else {
        "en-US".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_speed_presets_to_ssml_rates() {
        assert_eq!(map_speed_to_edge_rate("beginner"), "-22%");
        assert_eq!(map_speed_to_edge_rate("intermediate"), "-8%");
        assert_eq!(map_speed_to_edge_rate("conversational"), "+6%");
        assert_eq!(map_speed_to_edge_rate("fast"), "+22%");
        assert_eq!(map_speed_to_edge_rate("unknown"), "+0%");
    }

    #[test]
    fn resolves_bcp47_lang_from_voice_or_fallback() {
        assert_eq!(
            resolve_edge_lang("en-US-AndrewMultilingualNeural", false),
            "en-US"
        );
        assert_eq!(resolve_edge_lang("tr-TR-AhmetNeural", true), "tr-TR");
        assert_eq!(resolve_edge_lang("custom", true), "tr-TR");
        assert_eq!(resolve_edge_lang("custom", false), "en-US");
    }
}
