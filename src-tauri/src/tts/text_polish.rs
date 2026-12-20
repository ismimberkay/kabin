use reqwest::header::HeaderValue;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

const POLISH_TEXT_MODELS: &[&str] = &[
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-2.5-flash",
];
const MEGA_PARAGRAPH_THRESHOLD_CHARS: usize = 650;
const SPLIT_TARGET_CHARS: usize = 420;
const SPLIT_MIN_CHARS: usize = 200;
const TITLE_INPUT_MAX_CHARS: usize = 2500;
const TITLE_MAX_CHARS: usize = 60;
const MAX_GEMINI_TEXT_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct GeminiTextResponse {
    candidates: Option<Vec<GeminiTextCandidate>>,
}

#[derive(Deserialize)]
struct GeminiTextCandidate {
    content: Option<GeminiTextContent>,
}

#[derive(Deserialize)]
struct GeminiTextContent {
    parts: Option<Vec<GeminiTextPart>>,
}

#[derive(Deserialize)]
struct GeminiTextPart {
    text: Option<String>,
    #[serde(default)]
    thought: bool,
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

#[derive(Deserialize)]
struct GeminiModelListResponse {
    models: Option<Vec<GeminiModelEntry>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiModelEntry {
    name: Option<String>,
    supported_generation_methods: Option<Vec<String>>,
}

fn normalize_inline_chars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\u{00A0}' | '\u{2007}' | '\u{202F}' | '\t' => out.push(' '),
            '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}' | '\u{00AD}' => {}
            '\u{2018}' | '\u{2019}' => out.push('\''),
            '\u{201C}' | '\u{201D}' => out.push('"'),
            '\u{2013}' | '\u{2010}' | '\u{2011}' => out.push('-'),
            '\u{2014}' => out.push_str(" — "),
            _ => out.push(ch),
        }
    }
    out
}

fn collapse_spaces(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.trim().chars() {
        if ch.is_whitespace() {
            if !prev_space {
                result.push(' ');
                prev_space = true;
            }
        } else {
            result.push(ch);
            prev_space = false;
        }
    }
    result
        .replace(" ,", ",")
        .replace(" .", ".")
        .replace(" ;", ";")
        .replace(" :", ":")
        .replace(" !", "!")
        .replace(" ?", "?")
        .replace("  ", " ")
        .trim()
        .to_string()
}

fn is_decorative_divider(line: &str) -> bool {
    let non_ws: Vec<char> = line.chars().filter(|c| !c.is_whitespace()).collect();
    if non_ws.len() < 3 {
        return false;
    }
    let first = non_ws[0];
    let is_divider_char = matches!(
        first,
        '-' | '_' | '=' | '*' | '~' | '•' | '─' | '━' | '—' | '–'
    );
    is_divider_char && non_ws.iter().all(|&c| c == first)
}

fn is_standalone_page_number(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }

    if trimmed.chars().all(|c| c.is_ascii_digit()) && trimmed.len() <= 5 {
        return true;
    }

    let stripped = trimmed
        .trim_matches(|c: char| {
            c.is_whitespace() || matches!(c, '-' | '–' | '—' | '[' | ']' | '(' | ')' | '|' | '/')
        })
        .trim();

    if !stripped.is_empty() && stripped.chars().all(|c| c.is_ascii_digit()) && stripped.len() <= 5 {
        return true;
    }

    if let Some((left, right)) = stripped.split_once('/') {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty()
            && !r.is_empty()
            && l.len() <= 4
            && r.len() <= 4
            && l.chars().all(|c| c.is_ascii_digit())
            && r.chars().all(|c| c.is_ascii_digit())
        {
            return true;
        }
    }

    let lower = trimmed.to_ascii_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    if tokens.is_empty() {
        return false;
    }

    let is_page_prefix = matches!(tokens[0], "page" | "sayfa" | "p." | "pp." | "s.");
    if !is_page_prefix || tokens.len() < 2 || tokens.len() > 4 {
        return false;
    }

    let first_num_ok = tokens[1]
        .trim_matches(|c: char| matches!(c, '-' | '–' | '—' | '/' | '.'))
        .chars()
        .all(|c| c.is_ascii_digit() || c == '-' || c == '/');
    if !first_num_ok || !tokens[1].chars().any(|c| c.is_ascii_digit()) {
        return false;
    }

    match tokens.len() {
        2 => true,
        3 => tokens[2].chars().all(|c| c.is_ascii_digit() || c == '/'),
        4 => matches!(tokens[2], "of" | "/" | "-") && tokens[3].chars().all(|c| c.is_ascii_digit()),
        _ => false,
    }
}

fn is_list_item_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.starts_with("- ")
        || trimmed.starts_with("* ")
        || trimmed.starts_with("• ")
        || trimmed.starts_with("▪ ")
        || trimmed.starts_with("◦ ")
        || trimmed.starts_with("– ")
        || trimmed.starts_with("— ")
    {
        return true;
    }

    let mut chars = trimmed.chars().peekable();
    let mut digit_count = 0usize;
    while let Some(&c) = chars.peek() {
        if c.is_ascii_digit() {
            digit_count += 1;
            chars.next();
        } else {
            break;
        }
    }
    if digit_count > 0 && digit_count <= 3 {
        if let Some(delim) = chars.next() {
            if (delim == '.' || delim == ')') && chars.peek() == Some(&' ') {
                return true;
            }
        }
    }

    false
}

fn should_dehyphenate(prev: &str, next: &str) -> bool {
    if !prev.ends_with('-') {
        return false;
    }
    let without_hyphen = &prev[..prev.len() - 1];
    let Some(before_hyphen) = without_hyphen.chars().next_back() else {
        return false;
    };
    let Some(first_next) = next.chars().next() else {
        return false;
    };
    before_hyphen.is_alphabetic() && first_next.is_lowercase()
}

fn split_sentences(paragraph: &str) -> Vec<String> {
    let mut sentences = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = paragraph.chars().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        current.push(ch);

        let is_ender = matches!(ch, '.' | '!' | '?');
        if is_ender {
            let mut j = i + 1;
            while j < len && matches!(chars[j], '"' | '\'' | ')' | ']' | '”' | '’') {
                current.push(chars[j]);
                j += 1;
            }
            let at_end = j >= len;
            let followed_by_space = !at_end && chars[j].is_whitespace();
            if at_end || followed_by_space {
                let candidate = current.trim();
                let next_starts_upper = if followed_by_space {
                    let mut k = j;
                    while k < len && chars[k].is_whitespace() {
                        k += 1;
                    }
                    k >= len
                        || chars[k].is_uppercase()
                        || matches!(chars[k], '"' | '\'' | '(' | '«')
                } else {
                    true
                };

                if !candidate.is_empty() && next_starts_upper {
                    sentences.push(candidate.to_string());
                    current.clear();
                    i = j;
                    while i < len && chars[i].is_whitespace() {
                        i += 1;
                    }
                    continue;
                }
            }
            i = j;
            continue;
        }
        i += 1;
    }

    let tail = current.trim();
    if !tail.is_empty() {
        sentences.push(tail.to_string());
    }

    sentences
}

fn split_mega_paragraph(paragraph: &str) -> Vec<String> {
    if paragraph.chars().count() <= MEGA_PARAGRAPH_THRESHOLD_CHARS {
        return vec![paragraph.to_string()];
    }

    let sentences = split_sentences(paragraph);
    if sentences.len() <= 1 {
        return vec![paragraph.to_string()];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();

    for sentence in sentences {
        let sentence_len = sentence.chars().count();
        let current_len = current.chars().count();

        if current_len >= SPLIT_MIN_CHARS && current_len + 1 + sentence_len > SPLIT_TARGET_CHARS {
            chunks.push(current.trim().to_string());
            current.clear();
        }

        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(&sentence);
    }

    if !current.trim().is_empty() {
        chunks.push(current.trim().to_string());
    }

    if chunks.is_empty() {
        vec![paragraph.to_string()]
    } else {
        chunks
    }
}

fn strip_bare_urls(input: &str) -> String {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;

    while i < len {
        let rest = &input[i..];
        let rest_bytes = rest.as_bytes();
        let lower_prefix_matches = rest_bytes
            .get(..8)
            .map(|b| b.eq_ignore_ascii_case(b"https://"))
            .unwrap_or(false)
            || rest_bytes
                .get(..7)
                .map(|b| b.eq_ignore_ascii_case(b"http://"))
                .unwrap_or(false)
            || (rest_bytes.len() >= 7
                && rest_bytes
                    .get(..4)
                    .map(|b| b.eq_ignore_ascii_case(b"www."))
                    .unwrap_or(false));
        let valid_boundary = i == 0
            || input[..i]
                .chars()
                .next_back()
                .map(|c| c.is_whitespace() || matches!(c, '(' | '[' | '<' | '"' | '\''))
                .unwrap_or(true);

        if lower_prefix_matches && valid_boundary {
            let mut end = i;
            for (rel_idx, ch) in rest.char_indices() {
                if ch.is_whitespace() || matches!(ch, ')' | ']' | '>' | '"' | '\'') {
                    break;
                }
                end = i + rel_idx + ch.len_utf8();
            }
            while end > i {
                let last_ch = input[i..end].chars().next_back().unwrap();
                if matches!(last_ch, '.' | ',' | ';' | ':' | '!' | '?') {
                    end -= last_ch.len_utf8();
                } else {
                    break;
                }
            }
            i = end;
            continue;
        }

        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn is_numeric_footnote_inner(inner: &str) -> bool {
    let trimmed = inner.trim();
    if trimmed.is_empty() || trimmed.len() > 24 {
        return false;
    }
    let mut has_digit = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_digit() {
            has_digit = true;
        } else if !matches!(ch, ',' | '-' | '–' | '—' | ' ') {
            return false;
        }
    }
    has_digit
}

fn lowercase_en_turkish_safe(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'İ' => out.push('i'),
            '\u{0307}' => {}
            _ => {
                for lc in ch.to_lowercase() {
                    if lc != '\u{0307}' {
                        out.push(lc);
                    }
                }
            }
        }
    }
    out
}

fn lowercase_tr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'İ' => out.push('i'),
            'I' => out.push('ı'),
            '\u{0307}' => {}
            _ => {
                for lc in ch.to_lowercase() {
                    if lc != '\u{0307}' {
                        out.push(lc);
                    }
                }
            }
        }
    }
    out
}

fn is_stage_cue_normalized(cleaned: &str) -> bool {
    if cleaned.is_empty() {
        return false;
    }

    let words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.is_empty() || words.len() > 4 {
        return false;
    }

    let mut has_core = false;
    for word in &words {
        let is_core = matches!(
            *word,
            "applause"
                | "laughter"
                | "laughs"
                | "laughing"
                | "chuckles"
                | "cheers"
                | "cheering"
                | "inaudible"
                | "unintelligible"
                | "crosstalk"
                | "music"
                | "silence"
                | "pause"
                | "sighs"
                | "coughs"
                | "alkış"
                | "alkışlar"
                | "gülüşme"
                | "gülüşmeler"
                | "kahkaha"
                | "kahkahalar"
                | "müzik"
                | "sessizlik"
                | "duraklama"
        );
        let is_modifier = matches!(
            *word,
            "and"
                | "ve"
                | "prolonged"
                | "sustained"
                | "light"
                | "loud"
                | "brief"
                | "long"
                | "scattered"
                | "playing"
                | "background"
                | "noise"
                | "overlapping"
                | "speech"
                | "clears"
                | "throat"
                | "uzun"
                | "kısa"
                | "sesleri"
        );
        if is_core {
            has_core = true;
        } else if !is_modifier {
            return false;
        }
    }

    has_core
        || cleaned == "clears throat"
        || cleaned == "background noise"
        || cleaned == "overlapping speech"
}

fn is_stage_cue_inner(inner: &str) -> bool {
    let stripped = inner
        .trim()
        .trim_matches(|c: char| matches!(c, '.' | '!' | ',' | ';' | ':' | ' ' | '\t'));
    if stripped.is_empty() {
        return false;
    }
    let tr = lowercase_tr(stripped);
    if is_stage_cue_normalized(&tr) {
        return true;
    }
    let en = lowercase_en_turkish_safe(stripped);
    is_stage_cue_normalized(&en)
}

fn strip_footnotes_and_cues(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        if ch == '[' || ch == '(' {
            let close = if ch == '[' { ']' } else { ')' };
            let mut j = i + 1;
            while j < len && chars[j] != close && chars[j] != ch {
                j += 1;
            }
            if j < len && chars[j] == close {
                let inner: String = chars[i + 1..j].iter().collect();
                let should_strip = if ch == '[' {
                    inner.trim().is_empty()
                        || is_numeric_footnote_inner(&inner)
                        || is_stage_cue_inner(&inner)
                } else {
                    inner.trim().is_empty() || is_stage_cue_inner(&inner)
                };
                if should_strip {
                    if !out.is_empty() && !out.ends_with(' ') {
                        if let Some(&next_ch) = chars.get(j + 1) {
                            if next_ch.is_alphanumeric() {
                                out.push(' ');
                            }
                        }
                    }
                    i = j + 1;
                    continue;
                }
            }
        }
        out.push(ch);
        i += 1;
    }

    out
}

fn clean_inline_noise(line: &str) -> String {
    let normalized = normalize_inline_chars(line);
    let no_urls = strip_bare_urls(&normalized);
    let no_cues = strip_footnotes_and_cues(&no_urls);
    collapse_spaces(&no_cues)
}

enum PolishBlock {
    Prose(Vec<String>),
    List(Vec<String>),
}

pub fn polish_speech_local(raw: &str) -> String {
    let normalized_newlines = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks: Vec<PolishBlock> = Vec::new();
    let mut current_block: Option<PolishBlock> = None;

    for raw_line in normalized_newlines.lines() {
        let pre_cleaned = collapse_spaces(&normalize_inline_chars(raw_line));
        if pre_cleaned.is_empty() {
            if let Some(block) = current_block.take() {
                blocks.push(block);
            }
            continue;
        }

        if is_decorative_divider(&pre_cleaned) || is_standalone_page_number(&pre_cleaned) {
            if let Some(block) = current_block.take() {
                blocks.push(block);
            }
            continue;
        }

        let cleaned_line = clean_inline_noise(raw_line);
        if cleaned_line.is_empty() {
            continue;
        }

        if is_list_item_line(&cleaned_line) {
            match &mut current_block {
                Some(PolishBlock::List(items)) => items.push(cleaned_line),
                other => {
                    if let Some(block) = other.take() {
                        blocks.push(block);
                    }
                    current_block = Some(PolishBlock::List(vec![cleaned_line]));
                }
            }
            continue;
        }

        match &mut current_block {
            Some(PolishBlock::List(items)) => {
                if let Some(last) = items.last_mut() {
                    if should_dehyphenate(last, &cleaned_line) {
                        last.pop();
                        last.push_str(&cleaned_line);
                        continue;
                    }
                }
                if let Some(block) = current_block.take() {
                    blocks.push(block);
                }
                current_block = Some(PolishBlock::Prose(vec![cleaned_line]));
            }
            Some(PolishBlock::Prose(lines)) => lines.push(cleaned_line),
            None => current_block = Some(PolishBlock::Prose(vec![cleaned_line])),
        }
    }

    if let Some(block) = current_block.take() {
        blocks.push(block);
    }

    let mut paragraphs: Vec<String> = Vec::new();
    for block in blocks {
        match block {
            PolishBlock::List(items) => {
                let tidy_items: Vec<String> = items
                    .into_iter()
                    .map(|item| collapse_spaces(&item))
                    .filter(|item| !item.is_empty())
                    .collect();
                if !tidy_items.is_empty() {
                    paragraphs.push(tidy_items.join("\n"));
                }
            }
            PolishBlock::Prose(lines) => {
                let mut merged = String::new();
                for line in lines {
                    if merged.is_empty() {
                        merged.push_str(&line);
                    } else if should_dehyphenate(&merged, &line) {
                        merged.pop();
                        merged.push_str(&line);
                    } else {
                        merged.push(' ');
                        merged.push_str(&line);
                    }
                }
                let tidy = collapse_spaces(&merged);
                if tidy.is_empty() {
                    continue;
                }
                paragraphs.extend(split_mega_paragraph(&tidy));
            }
        }
    }

    paragraphs.join("\n\n")
}

fn describe_profile(tone: &str) -> String {
    let normalized: String = tone.split_whitespace().collect::<Vec<_>>().join(" ");
    match normalized.to_ascii_lowercase().as_str() {
        "" | "neutral" => "balanced, clear conference speech".to_string(),
        "diplomatic"
        | "eu-parliament"
        | "parliament"
        | "european parliament"
        | "european parliament speaker" => {
            "formal diplomatic / European Parliament plenary address".to_string()
        }
        "state-address" | "president" => {
            "dignified official state address / international summit speech".to_string()
        }
        "executive" | "boss" => "crisp corporate executive briefing".to_string(),
        "broadcast-anchor" => "clear studio broadcast news anchor bulletin".to_string(),
        "academic" => "articulate academic conference lecture".to_string(),
        "conversational" => "warm, natural conversational talk / interview".to_string(),
        _ => normalized,
    }
}

pub fn build_polish_system_instruction(language: &str, tone: &str) -> String {
    let language_rule = match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => {
            "Keep the output strictly in Turkish (Türkçe). Never translate it into English or another language."
        }
        _ => {
            "Keep the output strictly in American English. Never translate it into Turkish or another language."
        }
    };

    let profile = describe_profile(tone);

    format!(
        "You are a strict proofreader for a speech transcript.\n\
         {language_rule}\n\
         Reference pacing profile (paragraph and punctuation cleanliness only): {profile}.\n\
         Strict proofread-only rules:\n\
         1. NEVER rewrite, paraphrase, lengthen, summarize, add new sentences or ideas, or substitute valid words with synonyms. Keep the author's exact words and length.\n\
         2. ONLY fix:\n\
            - Clear grammar mistakes (for example, \"you is my love\" -> \"you are my love\", subject-verb agreement, wrong tense, or missing/wrong articles),\n\
            - Spelling and typo mistakes,\n\
            - Missing or broken punctuation and capitalization,\n\
            - Broken PDF or copy-paste line wraps, standalone page numbers, decorative dividers, and clean paragraph breaks lightly guided by the pacing profile above (NEVER change vocabulary or add/remove ideas).\n\
         3. If the input text already has no grammar, spelling, punctuation, or formatting errors, return it VERBATIM unchanged.\n\
         4. Return ONLY the corrected text itself with zero markdown fences, headers, titles, introductions, or commentary."
    )
}

fn strip_markdown_fences(text: &str) -> String {
    let trimmed = text.trim();
    if let Some(after_open) = trimmed.strip_prefix("```") {
        let body = match after_open.find('\n') {
            Some(idx) => &after_open[idx + 1..],
            None => after_open,
        };
        let body_trimmed = body.trim_end();
        let unwrapped = body_trimmed.strip_suffix("```").unwrap_or(body_trimmed);
        return unwrapped.trim().to_string();
    }
    trimmed.to_string()
}

fn extract_polished_text(body_text: &str) -> Result<String, String> {
    let parsed: GeminiTextResponse = serde_json::from_str(body_text)
        .map_err(|e| format!("Gemini metin yanıtı ayrıştırılamadı: {e}"))?;

    let parts = parsed
        .candidates
        .and_then(|mut c| c.drain(..).next())
        .and_then(|c| c.content)
        .and_then(|c| c.parts)
        .ok_or_else(|| "Gemini yanıtında düzenlenmiş metin bulunamadı.".to_string())?;

    let mut combined = String::new();
    for part in parts {
        if part.thought {
            continue;
        }
        if let Some(text) = part.text {
            combined.push_str(&text);
        }
    }

    let cleaned = strip_markdown_fences(&combined.replace("\r\n", "\n").replace('\r', "\n"));
    if cleaned.is_empty() {
        return Err("Gemini boş metin döndürdü.".to_string());
    }

    Ok(cleaned)
}

fn summarize_gemini_error(status: StatusCode, body_text: &str) -> String {
    let (message, api_status) = serde_json::from_str::<GeminiErrorEnvelope>(body_text)
        .ok()
        .and_then(|env| env.error)
        .map(|err| {
            (
                err.message.unwrap_or_default(),
                err.status.unwrap_or_default(),
            )
        })
        .unwrap_or_default();

    if status == StatusCode::TOO_MANY_REQUESTS || api_status == "RESOURCE_EXHAUSTED" {
        return "429 kota sınırı".to_string();
    }
    if status == StatusCode::UNAUTHORIZED
        || status == StatusCode::FORBIDDEN
        || message.contains("API_KEY_INVALID")
        || message.contains("API key not valid")
    {
        return format!("{} geçersiz veya yetkisiz API anahtarı", status.as_u16());
    }
    if status == StatusCode::NOT_FOUND {
        return "404 model bulunamadı".to_string();
    }

    let compact_msg: String = message
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(90)
        .collect();

    if compact_msg.is_empty() {
        format!("HTTP {}", status.as_u16())
    } else {
        format!("HTTP {} — {compact_msg}", status.as_u16())
    }
}

#[derive(Debug, Clone)]
pub struct GeminiTextError {
    pub message: String,
    pub rate_limited: bool,
}

impl std::fmt::Display for GeminiTextError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

fn is_valid_gemini_model_name(model: &str) -> bool {
    let trimmed = model.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.contains("..")
        && !trimmed.starts_with('.')
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn is_rate_limited(status: StatusCode, body_text: &str) -> bool {
    status == StatusCode::TOO_MANY_REQUESTS || body_text.contains("RESOURCE_EXHAUSTED")
}

fn should_try_next_model(status: StatusCode, rate_limited: bool) -> bool {
    if rate_limited {
        return false;
    }
    matches!(
        status,
        StatusCode::BAD_REQUEST
            | StatusCode::NOT_FOUND
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::INTERNAL_SERVER_ERROR
    )
}

fn is_auth_failure(status: StatusCode, body_text: &str) -> bool {
    status == StatusCode::UNAUTHORIZED
        || status == StatusCode::FORBIDDEN
        || body_text.contains("API_KEY_INVALID")
        || body_text.contains("API key not valid")
}

fn select_discovered_flash_text_models(body_text: &str, already_tried: &[&str]) -> Vec<String> {
    let Ok(parsed) = serde_json::from_str::<GeminiModelListResponse>(body_text) else {
        return Vec::new();
    };
    let Some(models) = parsed.models else {
        return Vec::new();
    };

    let mut flash_lite = Vec::new();
    let mut flash = Vec::new();

    for entry in models {
        let Some(raw_name) = entry.name else {
            continue;
        };
        let methods = entry.supported_generation_methods.unwrap_or_default();
        if !methods.iter().any(|m| m == "generateContent") {
            continue;
        }
        let id = raw_name.strip_prefix("models/").unwrap_or(&raw_name).trim();
        if !is_valid_gemini_model_name(id) {
            continue;
        }
        let lower = id.to_ascii_lowercase();
        if !lower.starts_with("gemini-") || !lower.contains("flash") {
            continue;
        }
        let is_excluded = lower.contains("-tts")
            || lower.contains("-image")
            || lower.contains("-embedding")
            || lower.contains("-audio")
            || lower.contains("-aqa")
            || lower.contains("-robotics")
            || lower.contains("-computer-use")
            || lower.contains("-live");
        if is_excluded
            || already_tried
                .iter()
                .any(|tried| tried.eq_ignore_ascii_case(id))
        {
            continue;
        }
        if lower.contains("flash-lite") {
            flash_lite.push(id.to_string());
        } else {
            flash.push(id.to_string());
        }
    }

    flash_lite.sort_by(|a, b| b.cmp(a));
    flash.sort_by(|a, b| b.cmp(a));
    flash_lite.extend(flash);
    flash_lite.truncate(2);
    flash_lite
}

async fn read_bounded_response_text(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<String, String> {
    if response
        .content_length()
        .map(|len| len > max_bytes as u64)
        .unwrap_or(false)
    {
        return Err("yanıt boyut sınırını aşıyor".to_string());
    }

    let initial_cap = response
        .content_length()
        .and_then(|len| usize::try_from(len).ok())
        .map(|len| len.min(max_bytes).min(64 * 1024))
        .unwrap_or(0);
    let mut bytes = Vec::with_capacity(initial_cap);

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len().saturating_add(chunk.len()) > max_bytes {
                    return Err("yanıt boyut sınırını aşıyor".to_string());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => return Err("yanıt okunamadı".to_string()),
        }
    }

    String::from_utf8(bytes).map_err(|_| "yanıt okunamadı".to_string())
}

async fn discover_flash_text_models(
    client: &reqwest::Client,
    api_key: &str,
    already_tried: &[&str],
) -> Vec<String> {
    let Ok(mut api_key_header) = HeaderValue::from_str(api_key) else {
        return Vec::new();
    };
    api_key_header.set_sensitive(true);

    let Ok(response) = client
        .get("https://generativelanguage.googleapis.com/v1beta/models")
        .timeout(Duration::from_secs(15))
        .header("x-goog-api-key", api_key_header)
        .send()
        .await
    else {
        return Vec::new();
    };

    if !response.status().is_success() {
        return Vec::new();
    }

    let Ok(body_text) = read_bounded_response_text(response, MAX_GEMINI_TEXT_RESPONSE_BYTES).await
    else {
        return Vec::new();
    };

    select_discovered_flash_text_models(&body_text, already_tried)
}

async fn request_gemini_text_for_model(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    system_instruction: &str,
    user_text: &str,
) -> Result<String, (StatusCode, String, bool, bool)> {
    if !is_valid_gemini_model_name(model) {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("geçersiz model adı: {model}"),
            false,
            false,
        ));
    }

    let mut api_key_header = HeaderValue::from_str(api_key).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            "geçersiz veya yetkisiz API anahtarı".to_string(),
            true,
            false,
        )
    })?;
    api_key_header.set_sensitive(true);

    let endpoint =
        format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent");

    let payload = json!({
        "systemInstruction": {
            "parts": [
                { "text": system_instruction }
            ]
        },
        "contents": [
            {
                "role": "user",
                "parts": [
                    { "text": user_text }
                ]
            }
        ]
    });

    let response = client
        .post(&endpoint)
        .timeout(Duration::from_secs(60))
        .header("x-goog-api-key", api_key_header)
        .json(&payload)
        .send()
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                "bağlantı hatası".to_string(),
                false,
                false,
            )
        })?;

    let status = response.status();
    let body_text = read_bounded_response_text(response, MAX_GEMINI_TEXT_RESPONSE_BYTES)
        .await
        .map_err(|msg| (status, msg, false, false))?;

    if !status.is_success() {
        let auth_err = is_auth_failure(status, &body_text);
        let rate_limited = is_rate_limited(status, &body_text);
        let summary = summarize_gemini_error(status, &body_text);
        return Err((status, summary, auth_err, rate_limited));
    }

    extract_polished_text(&body_text).map_err(|msg| (status, msg, false, false))
}

async fn run_gemini_text_request(
    client: &reqwest::Client,
    api_key: &str,
    system_instruction: &str,
    user_text: &str,
) -> Result<String, GeminiTextError> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err(GeminiTextError {
            message: "API anahtarı eksik".to_string(),
            rate_limited: false,
        });
    }

    let mut last_error = "bilinmeyen hata".to_string();

    for model in POLISH_TEXT_MODELS {
        match request_gemini_text_for_model(client, key, model, system_instruction, user_text).await
        {
            Ok(text) => return Ok(text),
            Err((_, summary, true, _)) => {
                return Err(GeminiTextError {
                    message: summary,
                    rate_limited: false,
                });
            }
            Err((_, summary, _, true)) => {
                return Err(GeminiTextError {
                    message: summary,
                    rate_limited: true,
                });
            }
            Err((status, summary, false, false)) => {
                last_error = summary;
                if !should_try_next_model(status, false) {
                    return Err(GeminiTextError {
                        message: last_error,
                        rate_limited: false,
                    });
                }
            }
        }
    }

    let discovered = discover_flash_text_models(client, key, POLISH_TEXT_MODELS).await;
    for model in discovered {
        match request_gemini_text_for_model(client, key, &model, system_instruction, user_text)
            .await
        {
            Ok(text) => return Ok(text),
            Err((_, summary, true, _)) => {
                return Err(GeminiTextError {
                    message: summary,
                    rate_limited: false,
                });
            }
            Err((_, summary, _, true)) => {
                return Err(GeminiTextError {
                    message: summary,
                    rate_limited: true,
                });
            }
            Err((_, summary, false, false)) => {
                last_error = summary;
            }
        }
    }

    Err(GeminiTextError {
        message: last_error,
        rate_limited: false,
    })
}

pub async fn polish_speech_gemini_with_client(
    client: &reqwest::Client,
    api_key: &str,
    raw: &str,
    language: &str,
    tone: &str,
) -> Result<String, GeminiTextError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(GeminiTextError {
            message: "Düzenlenecek metin boş olamaz.".to_string(),
            rate_limited: false,
        });
    }

    let system_instruction = build_polish_system_instruction(language, tone);
    run_gemini_text_request(client, api_key, &system_instruction, trimmed).await
}

pub async fn polish_speech_gemini(
    api_key: &str,
    raw: &str,
    language: &str,
    tone: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "HTTP istemcisi hatası".to_string())?;
    polish_speech_gemini_with_client(&client, api_key, raw, language, tone)
        .await
        .map_err(|e| e.message)
}

pub fn build_title_system_instruction(language: &str) -> String {
    let language_rule = match language.trim().to_ascii_lowercase().as_str() {
        "tr-en" => "Write the title in natural Turkish.",
        _ => "Write the title in concise English matching the speech.",
    };

    format!(
        "Generate a crisp 3 to 6 word title summarizing the provided speech.\n\
         {language_rule}\n\
         Return ONLY the title text: maximum 60 characters, no quotes, no markdown, no numbering, and no trailing period."
    )
}

pub fn sanitize_generated_title(raw: &str) -> Option<String> {
    let first_line = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .to_string();

    let stripped = first_line
        .trim_start_matches(['#', '-', '*', '>', '•'])
        .trim()
        .trim_matches(['"', '\'', '`', '*', '“', '”', '‘', '’', '«', '»'])
        .trim_end_matches(['.', ':', ';', '!', '?'])
        .trim();

    let collapsed = collapse_spaces(stripped);
    if collapsed.is_empty() {
        return None;
    }

    if collapsed.chars().count() <= TITLE_MAX_CHARS {
        return Some(collapsed);
    }

    let mut truncated = String::new();
    for word in collapsed.split_whitespace() {
        let candidate_len = if truncated.is_empty() {
            word.chars().count()
        } else {
            truncated.chars().count() + 1 + word.chars().count()
        };
        if candidate_len > TITLE_MAX_CHARS {
            break;
        }
        if !truncated.is_empty() {
            truncated.push(' ');
        }
        truncated.push_str(word);
    }

    if truncated.is_empty() {
        Some(collapsed.chars().take(TITLE_MAX_CHARS).collect())
    } else {
        Some(truncated)
    }
}

pub async fn generate_speech_title_gemini_with_client(
    client: &reqwest::Client,
    api_key: &str,
    raw: &str,
    language: &str,
) -> Result<String, GeminiTextError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(GeminiTextError {
            message: "Başlık üretilecek metin boş.".to_string(),
            rate_limited: false,
        });
    }

    let snippet: String = trimmed.chars().take(TITLE_INPUT_MAX_CHARS).collect();
    let system_instruction = build_title_system_instruction(language);
    let raw_title = run_gemini_text_request(client, api_key, &system_instruction, &snippet).await?;

    sanitize_generated_title(&raw_title).ok_or_else(|| GeminiTextError {
        message: "Geçerli bir başlık üretilemedi.".to_string(),
        rate_limited: false,
    })
}

pub async fn generate_speech_title_gemini(
    api_key: &str,
    raw: &str,
    language: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "HTTP istemcisi hatası".to_string())?;
    generate_speech_title_gemini_with_client(&client, api_key, raw, language)
        .await
        .map_err(|e| e.message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_polish_cleans_pdf_line_wraps_page_numbers_and_dividers() {
        let messy = "\
Page 1 of 4
Ladies and gentlemen, we are gath-
ered here today to discuss cli-
mate resilience across Europe.

---

- 2 -
First, we must accelerate grid moderni-
zation.
Second, local municipalities need predictable funding.

Sayfa 3
1. Expand cross-border interconnectors.
2. Support clean industrial transitions.";

        let cleaned = polish_speech_local(messy);
        assert!(!cleaned.contains("Page 1 of 4"));
        assert!(!cleaned.contains("- 2 -"));
        assert!(!cleaned.contains("Sayfa 3"));
        assert!(!cleaned.contains("---"));
        assert!(
            cleaned.contains("gathered here today to discuss climate resilience across Europe.")
        );
        assert!(cleaned.contains("accelerate grid modernization. Second, local municipalities"));
        assert!(cleaned.contains("1. Expand cross-border interconnectors."));
        assert!(cleaned.contains("2. Support clean industrial transitions."));
    }

    #[test]
    fn local_polish_splits_mega_wall_of_text_on_sentences_with_turkish_chars() {
        let sentences = [
            "Sayın başkan ve değerli delegeler, bugün iklim değişikliğiyle mücadelede somut adımları ele alıyoruz.",
            "Enerji dönüşümü yalnızca çevresel bir zorunluluk değil, aynı zamanda ekonomik dayanıklılık meselesidir.",
            "Şehirlerimizdeki ulaşım ağlarını yenilemek ve yenilenebilir kaynakların payını artırmak önceliğimizdir.",
            "Üniversiteler, yerel yönetimler ve özel sektör arasında güçlü bir iş birliği kurmak zorundayız.",
            "Özellikle genç mühendislerin ve araştırmacıların bu sürece doğrudan katılması büyük önem taşıyor.",
            "Bölgesel kalkınma fonlarının şeffaf biçimde yönlendirilmesi, adil dönüşümün temel güvencesidir.",
            "Önümüzdeki beş yılda karbon emisyonlarını ölçülebilir biçimde azaltmak için ortak takvim belirlemeliyiz.",
            "Gelecek nesillere yaşanabilir bir dünya bırakmak hepimizin ortak sorumluluğudur.",
        ];
        let mega = sentences.join(" ");
        assert!(mega.chars().count() > MEGA_PARAGRAPH_THRESHOLD_CHARS);

        let cleaned = polish_speech_local(&mega);
        let paragraphs: Vec<&str> = cleaned.split("\n\n").collect();
        assert!(paragraphs.len() >= 2);
        assert!(cleaned.contains("Sayın başkan"));
        assert!(cleaned.contains("iş birliği"));
        assert!(cleaned.contains("yaşanabilir bir dünya"));
        for p in paragraphs {
            assert!(!p.is_empty());
        }
    }

    #[test]
    fn extracts_gemini_polished_text_and_strips_code_fences() {
        let body = json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": "```text\nDistinguished delegates, thank you for convening today.\n\nOur shared responsibility is clear.\n```"
                    }]
                }
            }]
        })
        .to_string();

        let extracted = extract_polished_text(&body).unwrap();
        assert_eq!(
            extracted,
            "Distinguished delegates, thank you for convening today.\n\nOur shared responsibility is clear."
        );
    }

    #[test]
    fn build_system_instruction_preserves_language_and_profile() {
        let tr = build_polish_system_instruction("tr-en", "broadcast-anchor");
        assert!(tr.contains("Turkish"));
        assert!(tr.contains("broadcast news anchor"));

        let en = build_polish_system_instruction("en-tr", "diplomatic");
        assert!(en.contains("American English"));
        assert!(en.contains("European Parliament"));
    }

    #[test]
    fn build_system_instruction_enforces_strict_proofread_only_rules() {
        let prompt = build_polish_system_instruction("en-tr", "state-address");
        assert!(prompt.contains("NEVER rewrite, paraphrase, lengthen, summarize"));
        assert!(prompt.contains("substitute valid words with synonyms"));
        assert!(prompt.contains("grammar mistakes"));
        assert!(prompt.contains("Spelling and typo mistakes"));
        assert!(prompt.contains("punctuation and capitalization"));
        assert!(prompt.contains("clean paragraph breaks"));
        assert!(prompt.contains("VERBATIM unchanged"));
        assert!(!prompt.contains("smooth transitions"));
    }

    #[test]
    fn filters_thought_parts_when_extracting_text() {
        let body = json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "text": "Let me think about paragraph breaks first.", "thought": true },
                        { "text": "Honorable delegates, " },
                        { "text": "we convene at a decisive moment." }
                    ]
                }
            }]
        })
        .to_string();

        let extracted = extract_polished_text(&body).unwrap();
        assert_eq!(
            extracted,
            "Honorable delegates, we convene at a decisive moment."
        );
        assert!(!extracted.contains("Let me think"));
    }

    #[test]
    fn sanitizes_generated_titles_and_enforces_max_length() {
        assert_eq!(
            sanitize_generated_title("  # \"Avrupa Parlamentosu İklim Zirvesi.\" \nExtra line"),
            Some("Avrupa Parlamentosu İklim Zirvesi".to_string())
        );

        let long = "International Conference on Sustainable Maritime Logistics and Cross-Border Trade Modernization";
        let sanitized = sanitize_generated_title(long).unwrap();
        assert!(sanitized.chars().count() <= TITLE_MAX_CHARS);
        assert!(!sanitized.ends_with('.'));
    }

    #[test]
    fn selects_discovered_flash_text_models_excluding_tts_and_embeddings() {
        let body = json!({
            "models": [
                {
                    "name": "models/gemini-3.8-flash-lite-tts",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-3.5-flash-lite",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-3.9-flash-lite",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-3.9-flash",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-3.9-flash-image",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/text-embedding-004",
                    "supportedGenerationMethods": ["embedContent"]
                }
            ]
        })
        .to_string();

        let picked = select_discovered_flash_text_models(&body, POLISH_TEXT_MODELS);
        assert_eq!(
            picked,
            vec![
                "gemini-3.9-flash-lite".to_string(),
                "gemini-3.9-flash".to_string()
            ]
        );
    }

    #[test]
    fn summarizes_gemini_http_errors_concisely() {
        assert_eq!(
            summarize_gemini_error(
                StatusCode::TOO_MANY_REQUESTS,
                r#"{"error":{"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}"#
            ),
            "429 kota sınırı"
        );
        assert_eq!(
            summarize_gemini_error(
                StatusCode::NOT_FOUND,
                r#"{"error":{"message":"models/foo is not found","status":"NOT_FOUND"}}"#
            ),
            "404 model bulunamadı"
        );
        assert!(summarize_gemini_error(
            StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"temperature is not supported","status":"INVALID_ARGUMENT"}}"#
        )
        .contains("temperature is not supported"));
    }

    #[test]
    fn local_polish_glues_hyphenated_pdf_wraps_without_stray_space() {
        let raw = "Our envi-\nronmental policy requires sürdürüle-\nbilir energy and cross\u{2010}\nborder cooperation.";
        let cleaned = polish_speech_local(raw);
        assert_eq!(
            cleaned,
            "Our environmental policy requires sürdürülebilir energy and crossborder cooperation."
        );
    }

    #[test]
    fn local_polish_strips_footnotes_stage_cues_and_bare_urls() {
        let raw = "\
We must invest in clean grids[1] and resilient ports[12]. (applause)
Some speakers joked about delays [laughter] while citing data (https://example.org/report/2026) and http://data.europa.eu/climate.
[applause]
Thank you (especially our regional partners) for joining us (alkışlar).";

        let cleaned = polish_speech_local(raw);
        assert!(!cleaned.contains("[1]"));
        assert!(!cleaned.contains("[12]"));
        assert!(!cleaned.contains("(applause)"));
        assert!(!cleaned.contains("[applause]"));
        assert!(!cleaned.contains("[laughter]"));
        assert!(!cleaned.contains("(alkışlar)"));
        assert!(!cleaned.contains("https://"));
        assert!(!cleaned.contains("http://"));
        assert!(!cleaned.contains("()"));
        assert!(cleaned.contains("clean grids and resilient ports."));
        assert!(cleaned.contains("(especially our regional partners)"));
    }

    #[test]
    fn local_polish_preserves_bullet_and_numbered_list_items_on_separate_lines() {
        let raw = "\
Key priorities:
- Modernize power grids
- Expand rail transport
• Protect vulnerable households

Next steps:
1. Approve regional budget
2. Launch training grants";

        let cleaned = polish_speech_local(raw);
        assert!(cleaned.contains(
            "- Modernize power grids\n- Expand rail transport\n• Protect vulnerable households"
        ));
        assert!(cleaned.contains("1. Approve regional budget\n2. Launch training grants"));
        assert!(!cleaned.contains("grids - Expand"));
        assert!(!cleaned.contains("budget 2. Launch"));
    }

    #[test]
    fn rate_limit_429_bails_immediately_without_retrying_other_models() {
        assert!(!should_try_next_model(StatusCode::TOO_MANY_REQUESTS, true));
        assert!(should_try_next_model(StatusCode::NOT_FOUND, false));
        assert!(is_rate_limited(
            StatusCode::TOO_MANY_REQUESTS,
            r#"{"error":{"status":"RESOURCE_EXHAUSTED"}}"#
        ));
    }

    #[test]
    fn discovered_models_reject_path_injection_names() {
        let body = json!({
            "models": [
                {
                    "name": "models/gemini-flash/../evil",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-flash?key=1",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/gemini-3.9-flash-lite",
                    "supportedGenerationMethods": ["generateContent"]
                }
            ]
        })
        .to_string();

        let picked = select_discovered_flash_text_models(&body, POLISH_TEXT_MODELS);
        assert_eq!(picked, vec!["gemini-3.9-flash-lite".to_string()]);
    }

    #[test]
    fn stage_cue_matching_handles_turkish_and_english_uppercase_i() {
        assert!(is_stage_cue_inner("ALKIŞ"));
        assert!(is_stage_cue_inner("ALKIŞLAR"));
        assert!(is_stage_cue_inner("SESSİZLİK"));
        assert!(is_stage_cue_inner("KISA SESSİZLİK"));
        assert!(is_stage_cue_inner("MÜZİK"));
        assert!(is_stage_cue_inner("SILENCE"));
        assert!(is_stage_cue_inner("INAUDIBLE"));
        assert!(is_stage_cue_inner("LIGHT APPLAUSE"));

        let cleaned = polish_speech_local("Merhaba [ALKIŞ] dünya (SESSİZLİK) [INAUDIBLE].");
        assert_eq!(cleaned, "Merhaba dünya.");
    }

    #[test]
    fn strip_markdown_fences_handles_unclosed_leading_fences() {
        assert_eq!(
            strip_markdown_fences("```text\nDistinguished delegates, welcome."),
            "Distinguished delegates, welcome."
        );
        assert_eq!(
            strip_markdown_fences("```\nLine one.\n\nLine two."),
            "Line one.\n\nLine two."
        );
        assert_eq!(strip_markdown_fences("```"), "");
    }
}
