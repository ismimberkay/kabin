pub mod chunker;
pub mod edge;
pub mod gemini;
pub mod wav;

use std::fmt;

pub fn init_tls() {
    kothok_edge_tts::init_tls();
}

#[derive(Debug, Clone)]
pub struct SynthesizedAudio {
    pub bytes: Vec<u8>,
    pub mime_type: String,
    pub extension: String,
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
