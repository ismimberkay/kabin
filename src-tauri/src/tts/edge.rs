use crate::models::{TextChunkMeta, WordTiming};
use crate::tts::{ChunkTiming, SynthesizedAudio, TtsSynthError};
use kothok_edge_tts::{EdgeTts, Engine, TtsEvent};
use std::time::Duration;

const DEFAULT_EDGE_VOICE_EN: &str = "en-US-AndrewMultilingualNeural";
const DEFAULT_EDGE_VOICE_TR: &str = "tr-TR-AhmetNeural";
const EDGE_CHUNK_TIMEOUT_SECS: u64 = 45;

pub fn map_speed_to_edge_rate(speed: &str) -> &'static str {
    match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "-22%",
        "intermediate" => "-8%",
        "conversational" => "+6%",
        "fast" => "+22%",
        _ => "+0%",
    }
}

pub fn is_valid_edge_voice(voice: &str) -> bool {
    let trimmed = voice.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || !trimmed.ends_with("Neural")
        || !trimmed.contains('-')
        || trimmed.starts_with('-')
        || trimmed.contains("--")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return false;
    }
    let stem = &trimmed[..trimmed.len() - "Neural".len()];
    !stem.is_empty() && !stem.ends_with('-')
}

pub fn resolve_edge_voice<'a>(voice: &'a str, language: &str) -> &'a str {
    let trimmed = voice.trim();
    if is_valid_edge_voice(trimmed) {
        trimmed
    } else if language.trim().eq_ignore_ascii_case("tr-en") {
        DEFAULT_EDGE_VOICE_TR
    } else {
        DEFAULT_EDGE_VOICE_EN
    }
}

fn sanitize_edge_ssml_text(input: &str) -> String {
    input
        .chars()
        .filter(|&c| c >= '\x20' || matches!(c, '\t' | '\n' | '\r'))
        .collect()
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
    let effective_voice = resolve_edge_voice(voice, language);

    let lang = resolve_edge_lang(effective_voice, is_turkish);
    let rate = map_speed_to_edge_rate(speed);

    let mut mp3_bytes = Vec::new();
    let mut chunk_timings = Vec::with_capacity(chunks.len());
    let mut cumulative_sec = 0.0_f64;
    let sanitized_chunks: Vec<(usize, String)> = chunks
        .iter()
        .filter_map(|chunk| {
            let cleaned = sanitize_edge_ssml_text(&chunk.text);
            let trimmed = cleaned.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some((chunk.index, trimmed.to_string()))
            }
        })
        .collect();
    let strip_for_concat = sanitized_chunks.len() > 1;

    for (chunk_index, text) in &sanitized_chunks {
        let events = tokio::time::timeout(
            Duration::from_secs(EDGE_CHUNK_TIMEOUT_SECS),
            EdgeTts.synthesize(text, effective_voice, rate, &lang),
        )
        .await
        .map_err(|_| {
            TtsSynthError::ProviderError(format!(
                "Edge TTS timed out after {EDGE_CHUNK_TIMEOUT_SECS}s on chunk {chunk_index}"
            ))
        })?
        .map_err(|err| {
            TtsSynthError::ProviderError(format!("Edge TTS failed on chunk {chunk_index}: {err}"))
        })?;

        let (chunk_mp3, timing) =
            collect_edge_chunk_events(events, *chunk_index, cumulative_sec, strip_for_concat);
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
    strip_for_concat: bool,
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

    let effective_mp3 = if strip_for_concat {
        strip_mp3_headers_for_concat(&chunk_mp3).to_vec()
    } else {
        chunk_mp3
    };

    let duration_sec = if effective_mp3.is_empty() {
        words.clear();
        0.0
    } else {
        let last_word_rel_end = words
            .last()
            .map(|w| (w.end_sec - start_sec).max(0.0))
            .unwrap_or(0.0);
        parse_mp3_duration_sec(&effective_mp3)
            .unwrap_or_else(|| (effective_mp3.len() as f64 / 6000.0).max(last_word_rel_end))
    };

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

    (effective_mp3, timing)
}

fn parse_mp3_frame_header(bytes: &[u8], i: usize) -> Option<(usize, usize, u32)> {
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

    if i + 4 > bytes.len() || bytes[i] != 0xFF || (bytes[i + 1] & 0xE0) != 0xE0 {
        return None;
    }

    let version_id = (bytes[i + 1] >> 3) & 0x03;
    let layer_id = (bytes[i + 1] >> 1) & 0x03;
    let bitrate_idx = ((bytes[i + 2] >> 4) & 0x0F) as usize;
    let sr_idx = ((bytes[i + 2] >> 2) & 0x03) as usize;
    let padding = ((bytes[i + 2] >> 1) & 0x01) as usize;

    if version_id == 1 || layer_id == 0 || bitrate_idx == 0 || bitrate_idx == 15 || sr_idx == 3 {
        return None;
    }

    let sample_rate: u32 = match version_id {
        3 => [44_100, 48_000, 32_000][sr_idx],
        2 => [22_050, 24_000, 16_000][sr_idx],
        0 => [11_025, 12_000, 8_000][sr_idx],
        _ => return None,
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
        return None;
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
        _ => return None,
    };

    if frame_len < 4 {
        return None;
    }

    Some((frame_len, samples_per_frame, sample_rate))
}

fn skip_id3v2_prefix(bytes: &[u8]) -> usize {
    if bytes.len() >= 10 && &bytes[0..3] == b"ID3" {
        let size = (((bytes[6] & 0x7F) as usize) << 21)
            | (((bytes[7] & 0x7F) as usize) << 14)
            | (((bytes[8] & 0x7F) as usize) << 7)
            | ((bytes[9] & 0x7F) as usize);
        let footer = if (bytes[5] & 0x10) != 0 { 10 } else { 0 };
        (10 + size + footer).min(bytes.len())
    } else {
        0
    }
}

fn is_xing_or_vbri_frame(frame: &[u8]) -> bool {
    if frame.len() < 4 {
        return false;
    }
    let crc_offset = if (frame[1] & 0x01) == 0 {
        2usize
    } else {
        0usize
    };
    for &base in &[13usize, 21, 36] {
        let offset = base + crc_offset;
        if let Some(tag) = frame.get(offset..offset + 4) {
            if tag == b"Xing" || tag == b"Info" {
                return true;
            }
        }
    }
    let vbri_offset = 36 + crc_offset;
    frame.get(vbri_offset..vbri_offset + 4) == Some(b"VBRI".as_slice())
}

fn is_valid_trailing_mp3_boundary(tail: &[u8]) -> bool {
    tail.is_empty()
        || parse_mp3_frame_header(tail, 0).is_some()
        || tail.starts_with(b"TAG")
        || tail.starts_with(b"APETAGEX")
        || tail.starts_with(b"LYRICSBEGIN")
        || tail.iter().all(|&b| b == 0)
}

pub fn strip_mp3_headers_for_concat(bytes: &[u8]) -> &[u8] {
    let start = skip_id3v2_prefix(bytes);
    let mut end = bytes.len();

    if end >= start + 128 && &bytes[end - 128..end - 125] == b"TAG" {
        end -= 128;
    }

    let slice = &bytes[start..end];
    let mut scan = 0usize;
    let mut audio_start: Option<usize> = None;

    while scan + 4 <= slice.len() {
        if let Some((frame_len, _, _)) = parse_mp3_frame_header(slice, scan) {
            if scan + frame_len <= slice.len()
                && is_valid_trailing_mp3_boundary(&slice[scan + frame_len..])
            {
                let frame = &slice[scan..scan + frame_len];
                if is_xing_or_vbri_frame(frame) {
                    scan += frame_len;
                    continue;
                }
                audio_start = Some(scan);
                break;
            }
        }
        scan += 1;
    }

    let Some(first_audio) = audio_start else {
        return &[];
    };

    let mut pos = first_audio;
    while pos < slice.len() {
        if let Some((len, _, _)) = parse_mp3_frame_header(slice, pos) {
            if pos + len <= slice.len() {
                pos += len;
                continue;
            }
        }
        break;
    }

    if pos <= first_audio {
        &[]
    } else {
        &slice[first_audio..pos]
    }
}

pub fn parse_mp3_duration_sec(bytes: &[u8]) -> Option<f64> {
    let mut i = skip_id3v2_prefix(bytes);
    let end = if bytes.len() >= i + 128 && &bytes[bytes.len() - 128..bytes.len() - 125] == b"TAG" {
        bytes.len() - 128
    } else {
        bytes.len()
    };

    let mut total_sec = 0.0_f64;
    let mut frames = 0usize;

    while i + 4 <= end {
        let Some((frame_len, samples_per_frame, sample_rate)) = parse_mp3_frame_header(bytes, i)
        else {
            i += 1;
            continue;
        };

        if i + frame_len > end {
            i += 1;
            continue;
        }

        if frames == 0 {
            let next = i + frame_len;
            if !is_valid_trailing_mp3_boundary(&bytes[next..end]) {
                i += 1;
                continue;
            }
        }

        if frames == 0 && is_xing_or_vbri_frame(&bytes[i..i + frame_len]) {
            i += frame_len;
            continue;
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

fn is_bcp47_lang(subtag: &str) -> bool {
    (2..=3).contains(&subtag.len()) && subtag.bytes().all(|b| b.is_ascii_alphabetic())
}

fn is_bcp47_script(subtag: &str) -> bool {
    subtag.len() == 4 && subtag.bytes().all(|b| b.is_ascii_alphabetic())
}

fn is_bcp47_region(subtag: &str) -> bool {
    (subtag.len() == 2 && subtag.bytes().all(|b| b.is_ascii_alphabetic()))
        || (subtag.len() == 3 && subtag.bytes().all(|b| b.is_ascii_digit()))
}

fn format_bcp47_script(script: &str) -> String {
    let mut out = String::with_capacity(4);
    let mut chars = script.chars();
    if let Some(first) = chars.next() {
        out.push(first.to_ascii_uppercase());
        for ch in chars {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

fn resolve_edge_lang(voice: &str, is_turkish: bool) -> String {
    let trimmed = voice.trim();
    if trimmed.to_ascii_lowercase().contains("multilingual") {
        return if is_turkish {
            "tr-TR".to_string()
        } else {
            "en-US".to_string()
        };
    }

    let mut parts = trimmed.split('-');
    if let (Some(first), Some(second)) = (parts.next(), parts.next()) {
        if is_bcp47_lang(first) {
            let lang = first.to_ascii_lowercase();
            if is_bcp47_region(second) {
                let region = second.to_ascii_uppercase();
                return format!("{lang}-{region}");
            }
            if is_bcp47_script(second) {
                if let Some(third) = parts.next() {
                    if is_bcp47_region(third) {
                        let script = format_bcp47_script(second);
                        let region = third.to_ascii_uppercase();
                        return format!("{lang}-{script}-{region}");
                    }
                }
            }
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
        assert_eq!(
            resolve_edge_lang("en-US-AndrewMultilingualNeural", true),
            "tr-TR"
        );
        assert_eq!(
            resolve_edge_lang("de-DE-SeraphinaMultilingualNeural", true),
            "tr-TR"
        );
        assert_eq!(
            resolve_edge_lang("de-DE-SeraphinaMultilingualNeural", false),
            "en-US"
        );
        assert_eq!(resolve_edge_lang("tr-TR-AhmetNeural", false), "tr-TR");
        assert_eq!(resolve_edge_lang("tr-TR-AhmetNeural", true), "tr-TR");
        assert_eq!(resolve_edge_lang("fil-PH-AngeloNeural", false), "fil-PH");
        assert_eq!(
            resolve_edge_lang("sr-Latn-RS-NicholasNeural", false),
            "sr-Latn-RS"
        );
        assert_eq!(
            resolve_edge_lang("zh-Hans-CN-XiaoxiaoNeural", true),
            "zh-Hans-CN"
        );
        assert_eq!(resolve_edge_lang("es-419-AlonsoNeural", false), "es-419");
        assert_eq!(resolve_edge_lang("en-Kore", true), "tr-TR");
        assert_eq!(resolve_edge_lang("custom", true), "tr-TR");
        assert_eq!(resolve_edge_lang("custom", false), "en-US");
    }

    #[test]
    fn parses_mpeg2_24khz_48kbps_mp3_duration_and_offsets_word_boundaries() {
        let mut frame = [0u8; 144];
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

        let (mp3, timing) = collect_edge_chunk_events(events, 1, 5.0, false);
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

    #[test]
    fn parse_mp3_duration_continues_past_false_sync_bytes() {
        let mut valid_frame = [0u8; 144];
        valid_frame[0] = 0xFF;
        valid_frame[1] = 0xF3;
        valid_frame[2] = 0x64;
        valid_frame[3] = 0xC4;

        let mut payload = Vec::new();
        payload.extend_from_slice(&[0x00, 0xFF, 0xFB, 0xE0, 0x00, 0x11, 0x22]);
        for _ in 0..5 {
            payload.extend_from_slice(&valid_frame);
        }

        let dur =
            parse_mp3_duration_sec(&payload).expect("should find valid frames after false sync");
        assert!((dur - 0.12).abs() < 1e-6, "unexpected duration {dur}");
    }

    #[test]
    fn strip_mp3_headers_removes_id3v2_xing_and_id3v1() {
        let mut xing_frame = [0u8; 144];
        xing_frame[0] = 0xFF;
        xing_frame[1] = 0xF3;
        xing_frame[2] = 0x64;
        xing_frame[3] = 0xC4;
        xing_frame[21..25].copy_from_slice(b"Xing");

        let mut audio_frame = [0xAAu8; 144];
        audio_frame[0] = 0xFF;
        audio_frame[1] = 0xF3;
        audio_frame[2] = 0x64;
        audio_frame[3] = 0xC4;

        let mut full = Vec::new();
        full.extend_from_slice(b"ID3\x03\x00\x00\x00\x00\x00\x05hello");
        full.extend_from_slice(&xing_frame);
        full.extend_from_slice(&audio_frame);
        let mut id3v1 = [0u8; 128];
        id3v1[0..3].copy_from_slice(b"TAG");
        full.extend_from_slice(&id3v1);

        let stripped = strip_mp3_headers_for_concat(&full);
        assert_eq!(stripped, audio_frame.as_slice());
    }

    #[test]
    fn strip_mp3_headers_skips_false_sync_bytes_before_valid_frames() {
        let mut audio_frame = [0xBBu8; 144];
        audio_frame[0] = 0xFF;
        audio_frame[1] = 0xF3;
        audio_frame[2] = 0x64;
        audio_frame[3] = 0xC4;

        let mut payload = Vec::new();
        payload.extend_from_slice(&[0x00, 0xFF, 0xFB, 0xE0, 0x00, 0x11, 0x22]);
        payload.extend_from_slice(&audio_frame);
        payload.extend_from_slice(&audio_frame);

        let stripped = strip_mp3_headers_for_concat(&payload);
        assert_eq!(stripped.len(), 288);
        assert_eq!(&stripped[..144], audio_frame.as_slice());
    }

    #[test]
    fn strip_mp3_headers_retains_single_frame_and_trims_trailing_ape_or_zero_padding() {
        let mut audio_frame = vec![0xCCu8; 144];
        audio_frame[0] = 0xFF;
        audio_frame[1] = 0xF3;
        audio_frame[2] = 0x64;
        audio_frame[3] = 0xC4;

        let mut with_ape = audio_frame.clone();
        with_ape.extend_from_slice(b"APETAGEX\xD0\x07\x00\x00\x20\x00\x00\x00");
        assert_eq!(
            strip_mp3_headers_for_concat(&with_ape),
            audio_frame.as_slice()
        );

        let mut with_zeros = audio_frame.clone();
        with_zeros.extend_from_slice(&[0u8; 32]);
        assert_eq!(
            strip_mp3_headers_for_concat(&with_zeros),
            audio_frame.as_slice()
        );
    }

    #[test]
    fn strip_mp3_headers_returns_empty_slice_for_id3v2_and_corrupt_non_mpeg_bytes() {
        let mut junk = Vec::new();
        junk.extend_from_slice(b"ID3\x03\x00\x00\x00\x00\x00\x05hello");
        junk.extend_from_slice(b"NOT_MPEG_AUDIO_DATA_1234567890");

        let stripped = strip_mp3_headers_for_concat(&junk);
        assert!(stripped.is_empty());

        let (mp3, timing) = collect_edge_chunk_events(vec![TtsEvent::Audio(junk)], 2, 1.0, true);
        assert!(mp3.is_empty());
        assert_eq!(timing.duration_sec, 0.0);
    }

    #[test]
    fn resolves_invalid_edge_voice_to_language_default() {
        assert!(is_valid_edge_voice("en-US-AndrewMultilingualNeural"));
        assert!(is_valid_edge_voice("tr-TR-AhmetNeural"));
        assert!(!is_valid_edge_voice("Kore"));
        assert!(!is_valid_edge_voice(""));
        assert!(!is_valid_edge_voice("   "));
        assert!(!is_valid_edge_voice("Neural"));
        assert!(!is_valid_edge_voice("-Neural"));
        assert!(!is_valid_edge_voice("en-US-Neural"));
        assert!(!is_valid_edge_voice("en-US-Bad VoiceNeural"));
        assert!(!is_valid_edge_voice("en-US-Bad<tag>Neural"));

        assert_eq!(
            resolve_edge_voice("Kore", "en-tr"),
            "en-US-AndrewMultilingualNeural"
        );
        assert_eq!(resolve_edge_voice("Kore", "tr-en"), "tr-TR-AhmetNeural");
        assert_eq!(resolve_edge_voice("Kore", "TR-EN"), "tr-TR-AhmetNeural");
        assert_eq!(
            resolve_edge_voice("  en-GB-RyanNeural  ", "en-tr"),
            "en-GB-RyanNeural"
        );
    }

    #[test]
    fn empty_or_corrupt_mp3_discards_word_boundaries_and_returns_zero_duration() {
        let events = vec![
            TtsEvent::Audio(b"NOT_MPEG_DATA".to_vec()),
            TtsEvent::WordBoundary {
                offset: 1_000_000,
                duration: 5_000_000,
                text: "Ghost".to_string(),
            },
            TtsEvent::TurnEnd,
        ];
        let (mp3, timing) = collect_edge_chunk_events(events, 3, 2.5, true);
        assert!(mp3.is_empty());
        assert_eq!(timing.duration_sec, 0.0);
        assert!(timing.word_timings.is_none());
        assert!(timing.speech_start_sec.is_none());
        assert!(timing.speech_end_sec.is_none());
    }

    #[test]
    fn parse_mp3_duration_handles_single_frame_with_ape_or_zero_padding() {
        let mut frame = vec![0xAAu8; 144];
        frame[0] = 0xFF;
        frame[1] = 0xF3;
        frame[2] = 0x64;
        frame[3] = 0xC4;

        let mut with_ape = frame.clone();
        with_ape.extend_from_slice(b"APETAGEX\xD0\x07\x00\x00\x20\x00\x00\x00");
        let dur_ape = parse_mp3_duration_sec(&with_ape).expect("single frame + APEv2 should parse");
        assert!((dur_ape - 0.024).abs() < 1e-6);

        let mut with_zeros = frame;
        with_zeros.extend_from_slice(&[0u8; 32]);
        let dur_zeros =
            parse_mp3_duration_sec(&with_zeros).expect("single frame + zero padding should parse");
        assert!((dur_zeros - 0.024).abs() < 1e-6);
    }

    #[test]
    fn xing_and_vbri_detection_accounts_for_crc_protection_bit() {
        let mut crc_xing = [0u8; 144];
        crc_xing[0] = 0xFF;
        crc_xing[1] = 0xF2;
        crc_xing[2] = 0x64;
        crc_xing[3] = 0xC4;
        crc_xing[23..27].copy_from_slice(b"Xing");
        assert!(is_xing_or_vbri_frame(&crc_xing));

        let mut crc_vbri = [0u8; 144];
        crc_vbri[0] = 0xFF;
        crc_vbri[1] = 0xF2;
        crc_vbri[2] = 0x64;
        crc_vbri[3] = 0xC4;
        crc_vbri[38..42].copy_from_slice(b"VBRI");
        assert!(is_xing_or_vbri_frame(&crc_vbri));
    }

    #[test]
    fn sanitize_edge_ssml_text_strips_illegal_xml_control_chars_only() {
        let raw = "Hello\x00\x07\x0B\x0C\x1F\tWorld\r\nMerhaba ğüşıöç";
        assert_eq!(
            sanitize_edge_ssml_text(raw),
            "Hello\tWorld\r\nMerhaba ğüşıöç"
        );
    }
}
