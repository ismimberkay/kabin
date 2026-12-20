use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceDocument {
    pub title: String,
    pub text: String,
    pub paragraphs: Vec<String>,
    pub word_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WordTiming {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextChunkMeta {
    pub index: usize,
    pub text: String,
    pub start_char: usize,
    pub end_char: usize,
    pub weight: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech_start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech_end_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_timings: Option<Vec<WordTiming>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsRequest {
    pub text: String,
    pub language: String,
    pub speed: String,
    pub tone: String,
    pub engine: String,
    pub model: Option<String>,
    pub voice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsResult {
    pub cache_key: String,
    pub audio_path: String,
    pub mime_type: String,
    pub from_cache: bool,
    pub engine_used: String,
    pub fallback_notice: Option<String>,
    pub chunks: Vec<TextChunkMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub entry_count: usize,
    pub total_bytes: u64,
    pub cache_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSessionPayload {
    pub source_title: String,
    pub source_text: String,
    pub language: String,
    pub speed: String,
    pub tone: String,
    pub engine_used: String,
    pub tts_audio_path: String,
    pub clean_wav_base64: String,
    pub mix_wav_base64: String,
    pub original_gain: f32,
    pub translation_gain: f32,
    pub sync_offset_ms: i32,
    pub normalize: bool,
    pub stereo_split: bool,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMixPayload {
    pub session_id: String,
    pub mix_wav_base64: String,
    pub original_gain: f32,
    pub translation_gain: f32,
    pub sync_offset_ms: i32,
    pub normalize: bool,
    pub stereo_split: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMetadata {
    pub id: String,
    pub folder_name: String,
    pub folder_path: String,
    pub source_title: String,
    pub attempt_number: u32,
    pub created_at: String,
    pub language: String,
    pub speed: String,
    pub tone: String,
    pub engine_used: String,
    pub source_text: String,
    pub original_audio_path: String,
    pub clean_audio_path: String,
    pub mix_audio_path: String,
    pub original_gain: f32,
    pub translation_gain: f32,
    pub sync_offset_ms: i32,
    pub normalize: bool,
    pub stereo_split: bool,
    pub duration_sec: f64,
}

fn default_hide_text() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub gemini_api_key: String,
    pub default_gemini_model: String,
    pub default_gemini_voice: String,
    pub default_edge_voice_en: String,
    pub default_edge_voice_tr: String,
    pub preferred_mic_id: String,
    pub default_original_gain: f32,
    pub default_translation_gain: f32,
    pub echo_cancellation: bool,
    pub auto_gain_control: bool,
    pub noise_suppression: bool,
    pub output_dir: Option<String>,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default = "default_hide_text")]
    pub hide_text_during_practice: bool,
    #[serde(default)]
    pub api_key_in_keyring: bool,
    #[serde(default)]
    pub has_api_key: bool,
    #[serde(default)]
    pub api_key_hint: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            gemini_api_key: String::new(),
            default_gemini_model: "gemini-3.8-flash-lite-tts".to_string(),
            default_gemini_voice: "Kore".to_string(),
            default_edge_voice_en: "en-US-AndrewMultilingualNeural".to_string(),
            default_edge_voice_tr: "tr-TR-AhmetNeural".to_string(),
            preferred_mic_id: String::new(),
            default_original_gain: 0.30,
            default_translation_gain: 0.80,
            echo_cancellation: false,
            auto_gain_control: false,
            noise_suppression: false,
            output_dir: None,
            onboarding_completed: false,
            hide_text_during_practice: true,
            api_key_in_keyring: false,
            has_api_key: false,
            api_key_hint: None,
        }
    }
}

impl AppSettings {
    pub fn mask_api_key(key: &str) -> Option<String> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return None;
        }
        let chars: Vec<char> = trimmed.chars().collect();
        let len = chars.len();
        if len >= 10 {
            let prefix: String = chars[..4].iter().collect();
            let suffix: String = chars[len - 4..].iter().collect();
            Some(format!("{prefix}••••{suffix}"))
        } else if len >= 5 {
            let prefix: String = chars[..2].iter().collect();
            let suffix: String = chars[len - 2..].iter().collect();
            Some(format!("{prefix}••••{suffix}"))
        } else {
            Some("••••".to_string())
        }
    }

    pub fn redacted_for_ui(&self) -> Self {
        let trimmed = self.gemini_api_key.trim();
        let has_key = !trimmed.is_empty();
        let hint = Self::mask_api_key(trimmed);
        let mut redacted = self.clone();
        redacted.gemini_api_key = String::new();
        redacted.has_api_key = has_key;
        redacted.api_key_hint = hint;
        redacted
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsageStats {
    pub date: String,
    #[serde(default)]
    pub gemini_tts_calls: u32,
    #[serde(default)]
    pub cache_hits_saved: u32,
    #[serde(default)]
    pub gemini_text_polish_calls: u32,
    #[serde(default)]
    pub edge_tts_calls: u32,
    #[serde(default)]
    pub rate_limited_today: bool,
}

impl DailyUsageStats {
    pub fn fresh_for_date(date: String) -> Self {
        Self {
            date,
            gemini_tts_calls: 0,
            cache_hits_saved: 0,
            gemini_text_polish_calls: 0,
            edge_tts_calls: 0,
            rate_limited_today: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolishTextRequest {
    pub text: String,
    pub language: String,
    pub tone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolishTextResult {
    pub text: String,
    pub mode: String,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateTitleRequest {
    pub text: String,
    pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub display_name: String,
    pub supports_custom_tone: bool,
    pub requires_api_key: bool,
    pub default_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: Option<String>,
    pub release_notes: Option<String>,
    pub status: String,
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_api_key_formats_keys_safely() {
        assert_eq!(AppSettings::mask_api_key(""), None);
        assert_eq!(AppSettings::mask_api_key("   "), None);
        assert_eq!(AppSettings::mask_api_key("abcd").as_deref(), Some("••••"));
        assert_eq!(
            AppSettings::mask_api_key("abcdef").as_deref(),
            Some("ab••••ef")
        );
        assert_eq!(
            AppSettings::mask_api_key("  AIzaSyTestKey1234567xQ2  ").as_deref(),
            Some("AIza••••7xQ2")
        );
    }

    #[test]
    fn redacted_for_ui_strips_raw_secret_and_populates_metadata() {
        let mut settings = AppSettings::default();
        settings.gemini_api_key = "AIzaSySecretKey99997xQ2".to_string();
        settings.api_key_in_keyring = true;

        let redacted = settings.redacted_for_ui();
        assert!(redacted.gemini_api_key.is_empty());
        assert!(redacted.has_api_key);
        assert_eq!(redacted.api_key_hint.as_deref(), Some("AIza••••7xQ2"));
        assert!(redacted.api_key_in_keyring);

        let empty_redacted = AppSettings::default().redacted_for_ui();
        assert!(empty_redacted.gemini_api_key.is_empty());
        assert!(!empty_redacted.has_api_key);
        assert_eq!(empty_redacted.api_key_hint, None);
    }
}
