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
    for timing in timings {
        if timing.duration_sec.is_finite() && timing.duration_sec > 0.0 {
            total_duration += timing.duration_sec;
        }
    }

    for timing in timings {
        if let Some(chunk) = chunks.iter_mut().find(|c| c.index == timing.chunk_index) {
            chunk.start_sec = Some(timing.start_sec);
            chunk.duration_sec = Some(timing.duration_sec);
            chunk.speech_start_sec = timing.speech_start_sec;
            chunk.speech_end_sec = timing.speech_end_sec;
            chunk.word_timings = timing.word_timings.clone();
            if total_duration > 0.0 && timing.duration_sec.is_finite() && timing.duration_sec > 0.0 {
                chunk.weight = timing.duration_sec / total_duration;
            }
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
