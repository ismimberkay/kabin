use crate::models::{TextChunkMeta, WordTiming};
use crate::tts::{ChunkTiming, SynthesizedAudio, TtsSynthError};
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
    let mut chunk_timings = Vec::with_capacity(chunks.len());
    let mut cumulative_sec = 0.0_f64;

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

        let (chunk_mp3, timing) = collect_edge_chunk_events(events, chunk.index, cumulative_sec);
        cumulative_sec += timing.duration_sec;
        mp3_bytes.extend_from_slice(&chunk_mp3);
        chunk_timings.push(timing);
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
        chunk_timings,
    })
}

fn collect_edge_chunk_events(
    events: Vec<TtsEvent>,
    chunk_index: usize,
    start_sec: f64,
) -> (Vec<u8>, ChunkTiming) {
    let mut chunk_mp3 = Vec::new();
    let mut words = Vec::new();

    for event in events {
        match event {
            TtsEvent::Audio(frame) => {
                chunk_mp3.extend_from_slice(&frame);
            }
            TtsEvent::WordBoundary {
                offset,
                duration,
                text,
            } => {
                let word_start = start_sec + (offset as f64 / 10_000_000.0);
                let word_end = word_start + (duration as f64 / 10_000_000.0);
                words.push(WordTiming {
                    start_sec: word_start,
                    end_sec: word_end,
                    text,
                });
            }
            TtsEvent::TurnEnd => {}
        }
    }

    let last_word_rel_end = words
        .last()
        .map(|w| (w.end_sec - start_sec).max(0.0))
        .unwrap_or(0.0);

    let duration_sec = parse_mp3_duration_sec(&chunk_mp3)
        .unwrap_or_else(|| (chunk_mp3.len() as f64 / 6000.0).max(last_word_rel_end));

    let speech_start_sec = words.first().map(|w| w.start_sec);
    let speech_end_sec = words.last().map(|w| w.end_sec);

    let timing = ChunkTiming {
        chunk_index,
        start_sec,
        duration_sec,
        speech_start_sec,
        speech_end_sec,
        word_timings: if words.is_empty() { None } else { Some(words) },
    };

    (chunk_mp3, timing)
}

pub fn parse_mp3_duration_sec(bytes: &[u8]) -> Option<f64> {
    const MPEG1_L1_KBPS: [u32; 16] = [
        0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0,
    ];
    const MPEG1_L2_KBPS: [u32; 16] = [
        0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0,
    ];
    const MPEG1_L3_KBPS: [u32; 16] = [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
    ];
    const MPEG2_L1_KBPS: [u32; 16] = [
        0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0,
    ];
    const MPEG2_L23_KBPS: [u32; 16] = [
        0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
    ];

    let mut i = 0usize;
    if bytes.len() >= 10 && &bytes[0..3] == b"ID3" {
        let size = (((bytes[6] & 0x7F) as usize) << 21)
            | (((bytes[7] & 0x7F) as usize) << 14)
            | (((bytes[8] & 0x7F) as usize) << 7)
            | ((bytes[9] & 0x7F) as usize);
        let footer = if (bytes[5] & 0x10) != 0 { 10 } else { 0 };
        i = (10 + size + footer).min(bytes.len());
    }

    let mut total_sec = 0.0_f64;
    let mut frames = 0usize;

    while i + 4 <= bytes.len() {
        if bytes[i] != 0xFF || (bytes[i + 1] & 0xE0) != 0xE0 {
            i += 1;
            continue;
        }

        let version_id = (bytes[i + 1] >> 3) & 0x03;
        let layer_id = (bytes[i + 1] >> 1) & 0x03;
        let bitrate_idx = ((bytes[i + 2] >> 4) & 0x0F) as usize;
        let sr_idx = ((bytes[i + 2] >> 2) & 0x03) as usize;
        let padding = ((bytes[i + 2] >> 1) & 0x01) as usize;

        if version_id == 1 || layer_id == 0 || bitrate_idx == 0 || bitrate_idx == 15 || sr_idx == 3
        {
            i += 1;
            continue;
        }

        let sample_rate: u32 = match version_id {
            3 => [44_100, 48_000, 32_000][sr_idx],
            2 => [22_050, 24_000, 16_000][sr_idx],
            0 => [11_025, 12_000, 8_000][sr_idx],
            _ => {
                i += 1;
                continue;
            }
        };

        let bitrate_kbps: u32 = match (version_id == 3, layer_id) {
            (true, 3) => MPEG1_L1_KBPS[bitrate_idx],
            (true, 2) => MPEG1_L2_KBPS[bitrate_idx],
            (true, 1) => MPEG1_L3_KBPS[bitrate_idx],
            (false, 3) => MPEG2_L1_KBPS[bitrate_idx],
            (false, 2) | (false, 1) => MPEG2_L23_KBPS[bitrate_idx],
            _ => 0,
        };

        if bitrate_kbps == 0 {
            i += 1;
            continue;
        }

        let bitrate_bps = bitrate_kbps as usize * 1000;
        let sr = sample_rate as usize;
        let (samples_per_frame, frame_len) = match layer_id {
            3 => (384usize, ((12 * bitrate_bps) / sr + padding) * 4),
            2 => (1152usize, (144 * bitrate_bps) / sr + padding),
            1 => {
                if version_id == 3 {
                    (1152usize, (144 * bitrate_bps) / sr + padding)
                } else {
                    (576usize, (72 * bitrate_bps) / sr + padding)
                }
            }
            _ => {
                i += 1;
                continue;
            }
        };

        if frame_len < 4 || i + frame_len > bytes.len() {
            break;
        }

        total_sec += samples_per_frame as f64 / sample_rate as f64;
        frames += 1;
        i += frame_len;
    }

    if frames > 0 {
        Some(total_sec)
    } else {
        None
    }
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

    #[test]
    fn parses_mpeg2_24khz_48kbps_mp3_duration_and_offsets_word_boundaries() {
        let mut frame = vec![0u8; 144];
        frame[0] = 0xFF;
        frame[1] = 0xF3;
        frame[2] = 0x64;
        frame[3] = 0xC4;

        let mut ten_frames = Vec::with_capacity(144 * 10);
        for _ in 0..10 {
            ten_frames.extend_from_slice(&frame);
        }

        let dur = parse_mp3_duration_sec(&ten_frames).unwrap();
        assert!((dur - 0.24).abs() < 1e-6);

        let events = vec![
            TtsEvent::Audio(ten_frames),
            TtsEvent::WordBoundary {
                offset: 500_000,
                duration: 1_500_000,
                text: "Hello".to_string(),
            },
            TtsEvent::TurnEnd,
        ];

        let (mp3, timing) = collect_edge_chunk_events(events, 1, 5.0);
        assert_eq!(mp3.len(), 1440);
        assert_eq!(timing.chunk_index, 1);
        assert!((timing.start_sec - 5.0).abs() < 1e-6);
        assert!((timing.duration_sec - 0.24).abs() < 1e-6);
        let words = timing.word_timings.unwrap();
        assert_eq!(words.len(), 1);
        assert!((words[0].start_sec - 5.05).abs() < 1e-6);
        assert!((words[0].end_sec - 5.20).abs() < 1e-6);
        assert_eq!(words[0].text, "Hello");
    }
}
