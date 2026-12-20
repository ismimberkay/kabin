pub mod chunker;
pub mod edge;
pub mod gemini;
pub mod provider;
pub mod text_polish;
pub mod wav;

use crate::models::{TextChunkMeta, WordTiming};
use serde::{Deserialize, Serialize};
use std::fmt;

pub fn init_tls() {
    kothok_edge_tts::init_tls();
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChunkTiming {
    pub chunk_index: usize,
    pub start_sec: f64,
    pub duration_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech_start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech_end_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_timings: Option<Vec<WordTiming>>,
}

#[derive(Debug, Clone)]
pub struct SynthesizedAudio {
    pub bytes: Vec<u8>,
    pub mime_type: String,
    pub extension: String,
    pub chunk_timings: Vec<ChunkTiming>,
}

pub fn apply_chunk_timings(chunks: &mut [TextChunkMeta], timings: &[ChunkTiming]) {
    if chunks.is_empty() || timings.is_empty() {
        return;
    }

    let mut total_duration = 0.0_f64;
    for chunk in chunks.iter() {
        if let Some(timing) = timings.iter().rfind(|t| t.chunk_index == chunk.index) {
            if timing.duration_sec.is_finite() && timing.duration_sec > 0.0 {
                total_duration += timing.duration_sec;
            }
        }
    }

    let mut prev_end_sec = 0.0_f64;
    for chunk in chunks.iter_mut() {
        if let Some(timing) = timings.iter().rfind(|t| t.chunk_index == chunk.index) {
            chunk.start_sec = Some(timing.start_sec);
            chunk.duration_sec = Some(timing.duration_sec);
            chunk.speech_start_sec = timing.speech_start_sec;
            chunk.speech_end_sec = timing.speech_end_sec;
            chunk.word_timings = timing.word_timings.clone();

            let valid_dur = if timing.duration_sec.is_finite() && timing.duration_sec > 0.0 {
                timing.duration_sec
            } else {
                0.0
            };
            if timing.start_sec.is_finite() && timing.start_sec >= 0.0 {
                prev_end_sec = timing.start_sec + valid_dur;
            } else {
                prev_end_sec += valid_dur;
            }

            if total_duration > 0.0 {
                chunk.weight = if valid_dur > 0.0 {
                    valid_dur / total_duration
                } else {
                    0.0
                };
            }
        } else if total_duration > 0.0 {
            chunk.start_sec = Some(prev_end_sec);
            chunk.duration_sec = Some(0.0);
            chunk.speech_start_sec = None;
            chunk.speech_end_sec = None;
            chunk.word_timings = None;
            chunk.weight = 0.0;
        }
    }
}

#[derive(Debug, Clone)]
pub enum TtsSynthError {
    RateLimited(String),
    MissingApiKey(String),
    ProviderError(String),
}

impl fmt::Display for TtsSynthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TtsSynthError::RateLimited(msg) => write!(f, "Rate limited: {msg}"),
            TtsSynthError::MissingApiKey(msg) => write!(f, "Missing or invalid API key: {msg}"),
            TtsSynthError::ProviderError(msg) => write!(f, "TTS provider error: {msg}"),
        }
    }
}

impl std::error::Error for TtsSynthError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_chunk_timings_sets_zero_weight_for_zero_duration_chunks() {
        let mut chunks = vec![
            TextChunkMeta {
                index: 0,
                text: "First".to_string(),
                start_char: 0,
                end_char: 5,
                weight: 0.5,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
            TextChunkMeta {
                index: 1,
                text: "Second".to_string(),
                start_char: 6,
                end_char: 12,
                weight: 0.5,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
        ];
        let timings = [
            ChunkTiming {
                chunk_index: 0,
                start_sec: 0.0,
                duration_sec: 4.0,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
            ChunkTiming {
                chunk_index: 1,
                start_sec: 4.0,
                duration_sec: 0.0,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
        ];

        apply_chunk_timings(&mut chunks, &timings);
        assert!((chunks[0].weight - 1.0).abs() < 1e-6);
        assert!((chunks[1].weight - 0.0).abs() < 1e-6);
    }

    #[test]
    fn apply_chunk_timings_resets_unmatched_skipped_chunks_and_normalizes_weights_to_one() {
        let mut chunks = vec![
            TextChunkMeta {
                index: 0,
                text: "\x07".to_string(),
                start_char: 0,
                end_char: 1,
                weight: 0.1,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
            TextChunkMeta {
                index: 1,
                text: "Hello".to_string(),
                start_char: 2,
                end_char: 7,
                weight: 0.4,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
            TextChunkMeta {
                index: 2,
                text: "\x00\x1f".to_string(),
                start_char: 8,
                end_char: 10,
                weight: 0.1,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
            TextChunkMeta {
                index: 3,
                text: "World".to_string(),
                start_char: 11,
                end_char: 16,
                weight: 0.4,
                start_sec: None,
                duration_sec: None,
                speech_start_sec: None,
                speech_end_sec: None,
                word_timings: None,
            },
        ];

        let timings = [
            ChunkTiming {
                chunk_index: 1,
                start_sec: 0.0,
                duration_sec: 2.0,
                speech_start_sec: Some(0.1),
                speech_end_sec: Some(1.9),
                word_timings: None,
            },
            ChunkTiming {
                chunk_index: 3,
                start_sec: 2.35,
                duration_sec: 6.0,
                speech_start_sec: Some(2.4),
                speech_end_sec: Some(8.2),
                word_timings: None,
            },
        ];

        apply_chunk_timings(&mut chunks, &timings);

        assert_eq!(chunks[0].start_sec, Some(0.0));
        assert_eq!(chunks[0].duration_sec, Some(0.0));
        assert!((chunks[0].weight - 0.0).abs() < 1e-9);

        assert_eq!(chunks[1].start_sec, Some(0.0));
        assert_eq!(chunks[1].duration_sec, Some(2.0));
        assert!((chunks[1].weight - 0.25).abs() < 1e-9);

        assert_eq!(chunks[2].start_sec, Some(2.0));
        assert_eq!(chunks[2].duration_sec, Some(0.0));
        assert!((chunks[2].weight - 0.0).abs() < 1e-9);

        assert_eq!(chunks[3].start_sec, Some(2.35));
        assert_eq!(chunks[3].duration_sec, Some(6.0));
        assert!((chunks[3].weight - 0.75).abs() < 1e-9);

        let weight_sum: f64 = chunks.iter().map(|c| c.weight).sum();
        assert!((weight_sum - 1.0).abs() < 1e-9);
        assert!(chunks
            .iter()
            .all(|c| c.start_sec.is_some() && c.duration_sec.is_some()));
    }
}
