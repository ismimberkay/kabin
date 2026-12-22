use std::fmt;
use std::future::Future;
use std::pin::Pin;

use crate::models::{ProviderInfo, TextChunkMeta};
use crate::tts::{edge, gemini, SynthesizedAudio, TtsSynthError};

pub const GEMINI_LITE_PROVIDER_ID: &str = "gemini-lite";
pub const GEMINI_FLASH_PROVIDER_ID: &str = "gemini-flash";
pub const EDGE_PROVIDER_ID: &str = "edge";

pub const GEMINI_LITE_DEFAULT_MODEL: &str = "gemini-3.8-flash-lite-tts";
pub const GEMINI_FLASH_DEFAULT_MODEL: &str = "gemini-3.8-flash-tts";

pub type ProgressCallback<'a> = &'a (dyn Fn(usize, usize) + Send + Sync);

#[derive(Clone, Copy)]
pub struct TtsSynthesisContext<'a> {
    pub http_client: &'a reqwest::Client,
    pub api_key: &'a str,
    pub model: &'a str,
    pub voice: &'a str,
    pub language: &'a str,
    pub speed: &'a str,
    pub tone: &'a str,
    pub chunks: &'a [TextChunkMeta],
    pub on_progress: Option<ProgressCallback<'a>>,
}

impl fmt::Debug for TtsSynthesisContext<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TtsSynthesisContext")
            .field("http_client", &self.http_client)
            .field("api_key", &"[REDACTED]")
            .field("model", &self.model)
            .field("voice", &self.voice)
            .field("language", &self.language)
            .field("speed", &self.speed)
            .field("tone", &self.tone)
            .field("chunks", &self.chunks)
            .field("has_progress_callback", &self.on_progress.is_some())
            .finish()
    }
}

pub trait TtsProvider: Send + Sync {
    fn info(&self) -> ProviderInfo;

    fn synthesize<'a>(
        &'a self,
        ctx: &'a TtsSynthesisContext<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<SynthesizedAudio, TtsSynthError>> + Send + 'a>>;
}

pub struct GeminiLiteProvider;

impl TtsProvider for GeminiLiteProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: GEMINI_LITE_PROVIDER_ID.to_string(),
            display_name: "Gemini Flash Lite TTS".to_string(),
            supports_custom_tone: true,
            requires_api_key: true,
            default_model: Some(GEMINI_LITE_DEFAULT_MODEL.to_string()),
        }
    }

    fn synthesize<'a>(
        &'a self,
        ctx: &'a TtsSynthesisContext<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<SynthesizedAudio, TtsSynthError>> + Send + 'a>> {
        let model = if ctx.model.trim().is_empty() {
            GEMINI_LITE_DEFAULT_MODEL
        } else {
            ctx.model
        };
        Box::pin(gemini::synthesize_gemini_with_client(
            ctx.http_client,
            ctx.api_key,
            model,
            ctx.voice,
            ctx.language,
            ctx.speed,
            ctx.tone,
            ctx.chunks,
        ))
    }
}

pub struct GeminiFlashProvider;

impl TtsProvider for GeminiFlashProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: GEMINI_FLASH_PROVIDER_ID.to_string(),
            display_name: "Gemini Flash TTS".to_string(),
            supports_custom_tone: true,
            requires_api_key: true,
            default_model: Some(GEMINI_FLASH_DEFAULT_MODEL.to_string()),
        }
    }

    fn synthesize<'a>(
        &'a self,
        ctx: &'a TtsSynthesisContext<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<SynthesizedAudio, TtsSynthError>> + Send + 'a>> {
        let model = if ctx.model.trim().is_empty() {
            GEMINI_FLASH_DEFAULT_MODEL
        } else {
            ctx.model
        };
        Box::pin(gemini::synthesize_gemini_with_client(
            ctx.http_client,
            ctx.api_key,
            model,
            ctx.voice,
            ctx.language,
            ctx.speed,
            ctx.tone,
            ctx.chunks,
        ))
    }
}

pub struct EdgeProvider;

impl TtsProvider for EdgeProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: EDGE_PROVIDER_ID.to_string(),
            display_name: "Microsoft Edge Neural TTS".to_string(),
            supports_custom_tone: false,
            requires_api_key: false,
            default_model: None,
        }
    }

    fn synthesize<'a>(
        &'a self,
        ctx: &'a TtsSynthesisContext<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<SynthesizedAudio, TtsSynthError>> + Send + 'a>> {
        Box::pin(edge::synthesize_edge_with_progress(
            ctx.voice,
            ctx.language,
            ctx.speed,
            ctx.chunks,
            ctx.on_progress,
        ))
    }
}

pub struct ProviderRegistry {
    providers: Vec<Box<dyn TtsProvider>>,
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self {
            providers: Vec::new(),
        }
    }

    pub fn with_defaults() -> Self {
        let mut registry = Self::new();
        registry.register(Box::new(GeminiLiteProvider));
        registry.register(Box::new(GeminiFlashProvider));
        registry.register(Box::new(EdgeProvider));
        registry
    }

    pub fn register(&mut self, provider: Box<dyn TtsProvider>) {
        let id = provider.info().id;
        if let Some(slot) = self
            .providers
            .iter_mut()
            .find(|existing| existing.info().id == id)
        {
            *slot = provider;
        } else {
            self.providers.push(provider);
        }
    }

    pub fn get(&self, id: &str) -> Option<&dyn TtsProvider> {
        let target = id.trim();
        self.providers
            .iter()
            .find(|provider| provider.info().id == target)
            .map(|provider| provider.as_ref())
    }

    pub fn list(&self) -> Vec<ProviderInfo> {
        self.providers
            .iter()
            .map(|provider| provider.info())
            .collect()
    }
}

impl Default for ProviderRegistry {
    fn default() -> Self {
        Self::with_defaults()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts::ChunkTiming;

    struct MockLocalProvider {
        id: &'static str,
        display_name: &'static str,
        supports_custom_tone: bool,
        requires_api_key: bool,
    }

    impl TtsProvider for MockLocalProvider {
        fn info(&self) -> ProviderInfo {
            ProviderInfo {
                id: self.id.to_string(),
                display_name: self.display_name.to_string(),
                supports_custom_tone: self.supports_custom_tone,
                requires_api_key: self.requires_api_key,
                default_model: Some("mock-v1".to_string()),
            }
        }

        fn synthesize<'a>(
            &'a self,
            ctx: &'a TtsSynthesisContext<'a>,
        ) -> Pin<Box<dyn Future<Output = Result<SynthesizedAudio, TtsSynthError>> + Send + 'a>>
        {
            let count = ctx.chunks.len();
            Box::pin(async move {
                Ok(SynthesizedAudio {
                    bytes: vec![0x52, 0x49, 0x46, 0x46],
                    mime_type: "audio/wav".to_string(),
                    extension: "wav".to_string(),
                    chunk_timings: (0..count)
                        .map(|index| ChunkTiming {
                            chunk_index: index,
                            start_sec: index as f64,
                            duration_sec: 1.0,
                            speech_start_sec: Some(index as f64),
                            speech_end_sec: Some(index as f64 + 0.9),
                            word_timings: None,
                        })
                        .collect(),
                })
            })
        }
    }

    #[test]
    fn registry_with_defaults_exposes_expected_providers_and_flags() {
        let registry = ProviderRegistry::with_defaults();
        let list = registry.list();
        assert_eq!(list.len(), 3);

        assert_eq!(list[0].id, "gemini-lite");
        assert!(list[0].supports_custom_tone);
        assert!(list[0].requires_api_key);
        assert_eq!(
            list[0].default_model.as_deref(),
            Some("gemini-3.8-flash-lite-tts")
        );

        assert_eq!(list[1].id, "gemini-flash");
        assert!(list[1].supports_custom_tone);
        assert!(list[1].requires_api_key);
        assert_eq!(
            list[1].default_model.as_deref(),
            Some("gemini-3.8-flash-tts")
        );

        assert_eq!(list[2].id, "edge");
        assert!(!list[2].supports_custom_tone);
        assert!(!list[2].requires_api_key);
        assert_eq!(list[2].default_model, None);
    }

    #[test]
    fn registry_lookup_handles_known_and_unknown_ids() {
        let registry = ProviderRegistry::with_defaults();

        let lite = registry.get("gemini-lite").expect("gemini-lite registered");
        assert_eq!(lite.info().id, "gemini-lite");

        let flash = registry
            .get(" gemini-flash ")
            .expect("gemini-flash registered");
        assert_eq!(flash.info().id, "gemini-flash");

        let edge = registry.get("edge").expect("edge registered");
        assert!(!edge.info().requires_api_key);

        assert!(registry.get("nonexistent-engine").is_none());
    }

    #[tokio::test]
    async fn registry_supports_custom_mock_provider_registration_and_synthesis() {
        let mut registry = ProviderRegistry::with_defaults();
        registry.register(Box::new(MockLocalProvider {
            id: "kokoro-local",
            display_name: "Kokoro Local TTS",
            supports_custom_tone: false,
            requires_api_key: false,
        }));

        assert_eq!(registry.list().len(), 4);
        let provider = registry
            .get("kokoro-local")
            .expect("custom provider should be registered");
        let info = provider.info();
        assert_eq!(info.display_name, "Kokoro Local TTS");
        assert!(!info.supports_custom_tone);
        assert!(!info.requires_api_key);
        assert_eq!(info.default_model.as_deref(), Some("mock-v1"));

        let chunks = [TextChunkMeta {
            index: 0,
            text: "Hello booth".to_string(),
            start_char: 0,
            end_char: 11,
            weight: 1.0,
            start_sec: None,
            duration_sec: None,
            speech_start_sec: None,
            speech_end_sec: None,
            word_timings: None,
        }];
        let http_client = reqwest::Client::new();
        let ctx = TtsSynthesisContext {
            http_client: &http_client,
            api_key: "",
            model: "mock-v1",
            voice: "default",
            language: "en-tr",
            speed: "intermediate",
            tone: "diplomatic",
            chunks: &chunks,
            on_progress: None,
        };

        let audio = provider
            .synthesize(&ctx)
            .await
            .expect("mock provider synthesis should succeed");
        assert_eq!(audio.mime_type, "audio/wav");
        assert_eq!(audio.extension, "wav");
        assert_eq!(audio.bytes, vec![0x52, 0x49, 0x46, 0x46]);
        assert_eq!(audio.chunk_timings.len(), 1);
    }

    #[test]
    fn registry_replaces_existing_provider_with_same_id() {
        let mut registry = ProviderRegistry::with_defaults();
        registry.register(Box::new(MockLocalProvider {
            id: "edge",
            display_name: "Custom Edge Override",
            supports_custom_tone: true,
            requires_api_key: false,
        }));

        assert_eq!(registry.list().len(), 3);
        let edge = registry.get("edge").expect("edge should still exist");
        assert_eq!(edge.info().display_name, "Custom Edge Override");
        assert!(edge.info().supports_custom_tone);
    }

    #[test]
    fn synthesis_context_debug_redacts_api_key() {
        let http_client = reqwest::Client::new();
        let ctx = TtsSynthesisContext {
            http_client: &http_client,
            api_key: "AIzaSySuperSecretKey123456",
            model: "gemini-3.8-flash-lite-tts",
            voice: "Kore",
            language: "en-tr",
            speed: "intermediate",
            tone: "diplomatic",
            chunks: &[],
            on_progress: None,
        };
        let formatted = format!("{ctx:?}");
        assert!(!formatted.contains("AIzaSySuperSecretKey123456"));
        assert!(formatted.contains("[REDACTED]"));
    }
}
