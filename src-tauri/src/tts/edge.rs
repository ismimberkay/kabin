use crate::models::{TextChunkMeta, WordTiming};
use crate::tts::provider::ProgressCallback;
use crate::tts::{ChunkTiming, SynthesizedAudio, TtsSynthError};
use chrono::{DateTime, Utc};
use futures_util::{stream, SinkExt, StreamExt};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Error as WsError, Message},
};
use uuid::Uuid;

pub const DEFAULT_EDGE_VOICE_EN: &str = "en-US-AriaNeural";
const DEFAULT_EDGE_VOICE_TR: &str = "tr-TR-AhmetNeural";
pub const DEPRECATED_EDGE_VOICES: &[&str] = &[
    "en-US-AndrewMultilingualNeural",
    "en-US-AvaMultilingualNeural",
];
const EDGE_CHUNK_TIMEOUT_SECS: u64 = 45;
const EDGE_MAX_CONCURRENT_CHUNKS: usize = 3;
const EDGE_RETRY_BACKOFF_MS: [u64; 2] = [750, 1_500];

const EDGE_ENDPOINT_BASE: &str = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION: &str = "143.0.3650.75";
const SEC_MS_GEC_VERSION: &str = "2-143.0.3650.75";
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
    (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const EDGE_OUTPUT_FORMAT: &str = "audio-24khz-48kbitrate-mono-mp3";
const EDGE_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const EDGE_RECEIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const EDGE_MAX_CONNECT_ATTEMPTS: u8 = 3;
const EDGE_FALLBACK_SKEW_NUDGE_SECS: f64 = 60.0;

static CACHED_CLOCK_SKEW_MS: AtomicI64 = AtomicI64::new(0);

const WIN_EPOCH_SECS: f64 = 11_644_473_600.0;
const WINDOWS_TICKS_PER_SECOND: f64 = 1e9 / 100.0;

// Sec-MS-GEC v2 token constants ported from MIT-licensed rany2/edge-tts (drm.py).
const SHA256_INITIAL: [u32; 8] = [
    0x6A09_E667,
    0xBB67_AE85,
    0x3C6E_F372,
    0xA54F_F53A,
    0x510E_527F,
    0x9B05_688C,
    0x1F83_D9AB,
    0x5BE0_CD19,
];
const SHA256_STATE: [u32; 8] = [
    0xFD9F_BEA2,
    0x9124_3CE7,
    0xBE49_9094,
    0xCD2E_1E0A,
    0x6C00_6F49,
    0x04BD_35AB,
    0xFEB0_A7E4,
    0x03EF_FBD2,
];
const SHA256_SCHEDULE: [u32; 14] = [
    0xEB24_BF9E,
    0x1558_691F,
    0xA0C0_9EE2,
    0x0CFA_32BA,
    0xA622_EE8C,
    0xD1DD_9491,
    0xC0DD_25A0,
    0xF9E7_0AB6,
    0xF0C3_1573,
    0x7058_CE4E,
    0x7188_E606,
    0x00E5_AB33,
    0xD258_B060,
    0x7276_6564,
];
const SHA256_ROUND_CONSTANTS: [u32; 64] = [
    0x428A_2F98,
    0x7137_4491,
    0xB5C0_FBCF,
    0xE9B5_DBA5,
    0x3956_C25B,
    0x59F1_11F1,
    0x923F_82A4,
    0xAB1C_5ED5,
    0xD807_AA98,
    0x1283_5B01,
    0x2431_85BE,
    0x550C_7DC3,
    0x72BE_5D74,
    0x80DE_B1FE,
    0x9BDC_06A7,
    0xC19B_F174,
    0xE49B_69C1,
    0xEFBE_4786,
    0x0FC1_9DC6,
    0x240C_A1CC,
    0x2DE9_2C6F,
    0x4A74_84AA,
    0x5CB0_A9DC,
    0x76F9_88DA,
    0x983E_5152,
    0xA831_C66D,
    0xB003_27C8,
    0xBF59_7FC7,
    0xC6E0_0BF3,
    0xD5A7_9147,
    0x06CA_6351,
    0x1429_2967,
    0x27B7_0A85,
    0x2E1B_2138,
    0x4D2C_6DFC,
    0x5338_0D13,
    0x650A_7354,
    0x766A_0ABB,
    0x81C2_C92E,
    0x9272_2C85,
    0xA2BF_E8A1,
    0xA81A_664B,
    0xC24B_8B70,
    0xC76C_51A3,
    0xD192_E819,
    0xD699_0624,
    0xF40E_3585,
    0x106A_A070,
    0x19A4_C116,
    0x1E37_6C08,
    0x2748_774C,
    0x34B0_BCB5,
    0x391C_0CB3,
    0x4ED8_AA4A,
    0x5B9C_CA4F,
    0x682E_6FF3,
    0x748F_82EE,
    0x78A5_636F,
    0x84C8_7814,
    0x8CC7_0208,
    0x90BE_FFFA,
    0xA450_6CEB,
    0xBEF9_A3F7,
    0xC671_78F2,
];
const SHA256_ADJUSTMENT: u32 = 0xC9DC_06A7;
const SHA256_SIGMA0_ADJUSTMENT: u32 = 0x059C_0B80;
const SHA256_SIGMA1_ADJUSTMENT: u32 = 0x000B_92C0;

const CS64_COEFFICIENTS: [(u32, u32); 14] = [
    (0xE82E_91B1, 0xB327_00D0),
    (0x44DE_24C6, 0x88DF_F51D),
    (0x3BEB_65BC, 0x2951_4038),
    (0xC89C_5933, 0xB328_CBDF),
    (0x8D1E_C211, 0xD405_B4D5),
    (0x314E_F5D5, 0x26E5_5F3C),
    (0xE924_91B1, 0x6078_01C6),
    (0xF0A5_B9D5, 0x82B2_C1FB),
    (0x0606_4CF3, 0xFA51_A3DA),
    (0xDA79_FA60, 0x207C_C464),
    (0xBED2_0560, 0x3C3C_74F3),
    (0x89F9_C9F8, 0xD2D1_4B61),
    (0x35FA_38C6, 0xBB04_A2C1),
    (0xCB49_E3C6, 0xC562_6167),
];
const CS64_FACTOR: u32 = 0x8289_3933;
const CS64_ADJUSTMENT0: u32 = 0xF2F9_0B1A;
const CS64_ADJUSTMENT1: u32 = 0x0B1A_0000;

#[allow(deprecated)]
pub fn init_tls() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum EdgeTtsEvent {
    Audio(Vec<u8>),
    WordBoundary {
        offset: u64,
        duration: u64,
        text: String,
    },
    TurnEnd,
}

#[derive(Deserialize)]
struct EdgeAudioMetadata {
    #[serde(rename = "Metadata")]
    metadata: Vec<EdgeMetaItem>,
}

#[derive(Deserialize)]
struct EdgeMetaItem {
    #[serde(rename = "Type")]
    item_type: String,
    #[serde(rename = "Data")]
    data: EdgeMetaData,
}

#[derive(Deserialize)]
struct EdgeMetaData {
    #[serde(rename = "Offset")]
    offset: u64,
    #[serde(rename = "Duration")]
    duration: u64,
    #[serde(rename = "text")]
    text: EdgeMetaText,
}

#[derive(Deserialize)]
struct EdgeMetaText {
    #[serde(rename = "Text")]
    text: String,
}

#[inline]
fn sigma0(x: u32) -> u32 {
    x.rotate_right(7) ^ x.rotate_right(18) ^ (x >> 3)
}

#[inline]
fn sigma1(x: u32) -> u32 {
    x.rotate_right(17) ^ x.rotate_right(19) ^ (x >> 10)
}

fn expand_sha256_schedule(words: &mut [u32; 64], first_word: usize) {
    for index in first_word..64 {
        words[index] = sigma1(words[index - 2])
            .wrapping_add(words[index - 7])
            .wrapping_add(sigma0(words[index - 15]))
            .wrapping_add(words[index - 16]);
    }
}

fn sha256_rounds(state: [u32; 8], words: &[u32; 64], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    for index in first_round..64 {
        let round_const = if first_round == 14 && index == 14 {
            SHA256_ADJUSTMENT
        } else {
            SHA256_ROUND_CONSTANTS[index]
        };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(round_const)
            .wrapping_add(words[index]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [a, b, c, d, e, f, g, h]
}

fn sha256_v2_init(prefix: &[u8]) -> [u32; 8] {
    let mut words = [0u32; 64];
    words[14] = ((prefix[0] as u32) << 16) | ((prefix[1] as u32) << 8) | (prefix[2] as u32);
    words[15] = u32::from_be_bytes([prefix[3], prefix[4], prefix[5], prefix[6]]);

    for index in 16..30 {
        let mut value = SHA256_SCHEDULE[index - 16];
        if index - 2 >= 14 {
            let s1 = sigma1(words[index - 2]);
            value = value.wrapping_add(if index == 16 {
                s1 ^ SHA256_SIGMA1_ADJUSTMENT
            } else {
                s1
            });
        }
        if index - 7 >= 14 {
            value = value.wrapping_add(words[index - 7]);
        }
        if index - 15 >= 14 {
            let s0 = sigma0(words[index - 15]);
            value = value.wrapping_add(if index == 29 {
                s0 ^ SHA256_SIGMA0_ADJUSTMENT
            } else {
                s0
            });
        }
        words[index] = value;
    }

    words[30] = sigma1(words[28])
        .wrapping_add(words[23])
        .wrapping_add(sigma0(words[15]))
        .wrapping_add(words[14])
        .wrapping_add(SHA256_ADJUSTMENT)
        .wrapping_sub(SHA256_ROUND_CONSTANTS[14]);

    expand_sha256_schedule(&mut words, 31);
    let working = sha256_rounds(SHA256_STATE, &words, 14);
    let mut out = [0u32; 8];
    for i in 0..8 {
        out[i] = SHA256_INITIAL[i].wrapping_add(working[i]);
    }
    out
}

fn sha256_v2_digest(data: &[u8]) -> [u8; 32] {
    debug_assert!(data.len() >= 7);
    let length = 57 + data.len();
    let pad_zeros = (55isize - length as isize).rem_euclid(64) as usize;

    let mut padded = Vec::with_capacity((data.len() - 7) + 1 + pad_zeros + 8);
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    padded.resize(padded.len() + pad_zeros, 0);
    padded.extend_from_slice(&((length as u64) * 8).to_be_bytes());

    let mut state = sha256_v2_init(&data[..7]);
    for chunk in padded.as_chunks::<64>().0 {
        let mut words = [0u32; 64];
        for (i, &w) in chunk.as_chunks::<4>().0.iter().enumerate() {
            words[i] = u32::from_be_bytes(w);
        }
        expand_sha256_schedule(&mut words, 16);
        let working = sha256_rounds(state, &words, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(working[i]);
        }
    }

    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

fn words_le4_even(data: &[u8]) -> Vec<u32> {
    let rem = data.len() % 4;
    let padded_len = if rem == 0 {
        data.len()
    } else {
        data.len() + (4 - rem)
    };
    let mut words = Vec::with_capacity((padded_len / 4) + 1);
    for chunk in data.chunks(4) {
        let mut buf = [0u8; 4];
        buf[..chunk.len()].copy_from_slice(chunk);
        words.push(u32::from_le_bytes(buf));
    }
    if words.len() % 2 != 0 {
        words.push(0);
    }
    words
}

fn cs64_digest(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [
        key_a.wrapping_mul(CS64_FACTOR),
        key_b.wrapping_mul(CS64_FACTOR),
    ];

    let mut terms = Vec::with_capacity(CS64_COEFFICIENTS.len() + (data.len() / 4) + 4);
    let mut offsets = Vec::with_capacity(terms.capacity());
    for (index, &(coeff, offset)) in CS64_COEFFICIENTS.iter().enumerate() {
        terms.push(coeff.wrapping_mul(factors[index % 2]));
        offsets.push(offset);
    }

    let mut prefixed = Vec::with_capacity(1 + data.len());
    prefixed.push(0);
    prefixed.extend_from_slice(data);

    for (index, word) in words_le4_even(&prefixed).into_iter().enumerate() {
        let mut term = word.wrapping_mul(if index % 2 == 0 { key_a } else { key_b });
        let mut offset = word.rotate_left(16).wrapping_mul(if index % 2 == 0 {
            0xEF05_69FB
        } else {
            0xC317_13DB
        });
        if index == 0 {
            term = term.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(factors[0]));
            offset = offset.wrapping_add(CS64_ADJUSTMENT1);
        }
        terms.push(term);
        offsets.push(offset);
    }

    let mut swap_acc = 0u32;
    let mut swap_last = 0u32;
    let mut state = 0u32;
    let mut acc = 0u32;

    for index in (0..terms.len()).step_by(2) {
        let x = terms[index];
        let y = terms[index + 1];

        let t = offsets[index].wrapping_add(x).rotate_left(16);
        let q = t.wrapping_mul(0x76F5_0F34);
        swap_acc =
            swap_acc.wrapping_add(q.rotate_left(16).wrapping_mul(0xC3EF_EA97).wrapping_add(q));

        let t = offsets[index + 1].wrapping_add(y).rotate_left(16);
        let q = t.wrapping_mul(0x1881_CE3C);
        swap_last = q.rotate_left(16).wrapping_mul(0x35BD_1EC9).wrapping_add(q);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = state.rotate_left(16).wrapping_mul(0xCF98_B111);
        state = state.rotate_left(16).wrapping_mul(0x8708_5B9F);
        state = state.rotate_left(16).wrapping_mul(0x12CE_B96D);
        state = state.rotate_left(16).wrapping_mul(0x257E_1D83);
        acc = acc.wrapping_add(state);

        let t = state.wrapping_mul(key_b).wrapping_add(y);
        let t = t.rotate_left(16).wrapping_mul(0xA274_16F5);
        let t = t.rotate_left(16).wrapping_mul(0xD383_96FF);
        state = t
            .rotate_left(16)
            .wrapping_mul(0x7C93_2B89)
            .rotate_left(16)
            .wrapping_mul(0xBFA4_9F69);
        acc = acc.wrapping_add(state);
    }

    (swap_last ^ state, swap_acc ^ acc)
}

fn generate_sec_ms_gec_v2(unix_timestamp: f64) -> String {
    let mut ticks = unix_timestamp + WIN_EPOCH_SECS;
    ticks -= ticks.rem_euclid(300.0);
    ticks *= WINDOWS_TICKS_PER_SECOND;
    let payload = format!("{ticks:.0}{TRUSTED_CLIENT_TOKEN}");
    let digest = sha256_v2_digest(payload.as_bytes());
    let (cs_lo, cs_hi) = cs64_digest(payload.as_bytes(), &digest);
    let mut cs_bytes = [0u8; 8];
    cs_bytes[..4].copy_from_slice(&cs_lo.to_le_bytes());
    cs_bytes[4..].copy_from_slice(&cs_hi.to_le_bytes());
    format!(
        "{}-{}",
        hex::encode_upper(cs_bytes),
        hex::encode_upper(digest)
    )
}

fn current_unix_timestamp() -> f64 {
    let now = Utc::now();
    now.timestamp() as f64 + (now.timestamp_subsec_nanos() as f64 / 1e9)
}

fn current_edge_date_string() -> String {
    Utc::now()
        .format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)")
        .to_string()
}

fn random_hex_id(uppercase: bool) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    if uppercase {
        raw.to_ascii_uppercase()
    } else {
        raw
    }
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\'' => out.push_str("&apos;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn build_edge_ssml(text: &str, voice: &str, rate: &str, lang: &str) -> String {
    let escaped_text = xml_escape(&sanitize_edge_ssml_text(text));
    let escaped_voice = xml_escape(voice);
    let escaped_rate = xml_escape(rate);
    let escaped_lang = xml_escape(lang);
    format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='{escaped_lang}'>\
         <voice name='{escaped_voice}'>\
         <prosody pitch='+0Hz' rate='{escaped_rate}' volume='+0%'>\
         {escaped_text}\
         </prosody></voice></speak>"
    )
}

fn parse_binary_audio(bin: &[u8]) -> Option<Vec<u8>> {
    let b0 = *bin.first()?;
    let b1 = *bin.get(1)?;
    let header_len = u16::from_be_bytes([b0, b1]) as usize;
    let header_end = 2usize.checked_add(header_len)?;
    let header = bin.get(2..header_end)?;
    let data = bin.get(header_end..)?;

    let is_audio = header
        .split(|&b| b == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
        .any(|line| line == b"Path:audio");

    if is_audio {
        Some(data.to_vec())
    } else {
        None
    }
}

fn split_protocol_message(text: &str) -> (HashMap<String, String>, &str) {
    let mut headers = HashMap::new();
    let body = match text.find("\r\n\r\n") {
        Some(sep) => {
            for line in text[..sep].split("\r\n") {
                if let Some((key, val)) = line.split_once(':') {
                    headers.insert(key.trim().to_string(), val.trim().to_string());
                }
            }
            &text[sep + 4..]
        }
        None => "",
    };
    (headers, body)
}

fn parse_word_boundaries(body: &str) -> Vec<EdgeTtsEvent> {
    let Ok(md) = serde_json::from_str::<EdgeAudioMetadata>(body) else {
        return Vec::new();
    };
    md.metadata
        .into_iter()
        .filter(|item| item.item_type == "WordBoundary")
        .map(|item| EdgeTtsEvent::WordBoundary {
            offset: item.data.offset,
            duration: item.data.duration,
            text: item.data.text.text,
        })
        .collect()
}

fn parse_server_date_skew_secs(date_header: &str, client_now_secs: f64) -> Option<f64> {
    let parsed = DateTime::parse_from_rfc2822(date_header.trim()).ok()?;
    let server_secs = parsed.timestamp() as f64;
    Some(server_secs - client_now_secs)
}

fn cached_clock_skew_secs() -> f64 {
    CACHED_CLOCK_SKEW_MS.load(Ordering::Relaxed) as f64 / 1000.0
}

fn store_clock_skew_secs(skew_secs: f64) {
    if !skew_secs.is_finite() {
        return;
    }
    let ms = (skew_secs * 1000.0).round();
    let clamped = ms.clamp(i64::MIN as f64, i64::MAX as f64) as i64;
    CACHED_CLOCK_SKEW_MS.store(clamped, Ordering::Relaxed);
}

type EdgeWsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect_edge_ws() -> Result<EdgeWsStream, String> {
    let mut skew_secs = cached_clock_skew_secs();
    let mut last_err = String::new();

    for attempt in 0..EDGE_MAX_CONNECT_ATTEMPTS {
        let now_secs = current_unix_timestamp();
        let gec = generate_sec_ms_gec_v2(now_secs + skew_secs);
        let conn_id = random_hex_id(false);
        let muid = random_hex_id(true);

        let url = format!(
            "wss://{EDGE_ENDPOINT_BASE}/edge/v1\
             ?TrustedClientToken={TRUSTED_CLIENT_TOKEN}\
             &ConnectionId={conn_id}\
             &Sec-MS-GEC={gec}\
             &Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
        );

        let mut req = url
            .into_client_request()
            .map_err(|e| format!("Invalid Edge TTS WebSocket request: {e}"))?;
        let headers = req.headers_mut();
        headers.insert("origin", HeaderValue::from_static(EDGE_ORIGIN));
        headers.insert("user-agent", HeaderValue::from_static(EDGE_USER_AGENT));
        headers.insert(
            "cookie",
            HeaderValue::from_str(&format!("muid={muid};"))
                .map_err(|e| format!("Invalid Edge TTS cookie header: {e}"))?,
        );
        headers.insert("pragma", HeaderValue::from_static("no-cache"));
        headers.insert("cache-control", HeaderValue::from_static("no-cache"));
        headers.insert(
            "accept-language",
            HeaderValue::from_static("en-US,en;q=0.9"),
        );
        headers.insert(
            "accept-encoding",
            HeaderValue::from_static("gzip, deflate, br, zstd"),
        );

        match tokio::time::timeout(EDGE_CONNECT_TIMEOUT, connect_async(req)).await {
            Ok(Ok((ws, _resp))) => {
                store_clock_skew_secs(skew_secs);
                return Ok(ws);
            }
            Ok(Err(WsError::Http(resp))) => {
                let status = resp.status();
                last_err = format!("HTTP error: {status}");
                if status.as_u16() == 403 || status.as_u16() == 401 {
                    let server_skew = resp
                        .headers()
                        .get("date")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|d| parse_server_date_skew_secs(d, current_unix_timestamp()));
                    if let Some(exact_skew) = server_skew {
                        skew_secs = exact_skew;
                        store_clock_skew_secs(exact_skew);
                    } else {
                        skew_secs += EDGE_FALLBACK_SKEW_NUDGE_SECS;
                    }
                    if attempt + 1 < EDGE_MAX_CONNECT_ATTEMPTS {
                        continue;
                    }
                }
                return Err(format!("Edge TTS WebSocket handshake failed: {last_err}"));
            }
            Ok(Err(err)) => {
                last_err = err.to_string();
                if attempt + 1 < EDGE_MAX_CONNECT_ATTEMPTS {
                    continue;
                }
            }
            Err(_) => {
                last_err = format!(
                    "WebSocket connect timed out after {}s",
                    EDGE_CONNECT_TIMEOUT.as_secs()
                );
                if attempt + 1 < EDGE_MAX_CONNECT_ATTEMPTS {
                    continue;
                }
            }
        }
    }

    Err(format!(
        "Edge TTS WebSocket connect failed (client {CHROMIUM_FULL_VERSION}): {last_err}"
    ))
}

async fn synthesize_edge_chunk(
    text: &str,
    voice: &str,
    rate: &str,
    lang: &str,
) -> Result<Vec<EdgeTtsEvent>, String> {
    let mut ws = connect_edge_ws().await?;

    let config_timestamp = current_edge_date_string();
    let config_msg = format!(
        "X-Timestamp:{config_timestamp}\r\n\
         Content-Type:application/json; charset=utf-8\r\n\
         Path:speech.config\r\n\r\n\
         {{\"context\":{{\"synthesis\":{{\"audio\":{{\
         \"metadataoptions\":{{\
         \"sentenceBoundaryEnabled\":\"false\",\
         \"wordBoundaryEnabled\":\"true\"}},\
         \"outputFormat\":\"{EDGE_OUTPUT_FORMAT}\"}}}}}}}}\r\n"
    );
    ws.send(Message::Text(config_msg))
        .await
        .map_err(|e| format!("Failed to send speech.config: {e}"))?;

    let request_id = random_hex_id(false);
    let ssml_timestamp = current_edge_date_string();
    let ssml = build_edge_ssml(text, voice, rate, lang);
    let ssml_msg = format!(
        "X-RequestId:{request_id}\r\n\
         Content-Type:application/ssml+xml\r\n\
         X-Timestamp:{ssml_timestamp}Z\r\n\
         Path:ssml\r\n\r\n{ssml}"
    );
    ws.send(Message::Text(ssml_msg))
        .await
        .map_err(|e| format!("Failed to send SSML request: {e}"))?;

    let mut events = Vec::new();
    let mut got_audio = false;

    loop {
        let next = tokio::time::timeout(EDGE_RECEIVE_IDLE_TIMEOUT, ws.next())
            .await
            .map_err(|_| {
                format!(
                    "Edge TTS receive idle timeout exceeded ({}s)",
                    EDGE_RECEIVE_IDLE_TIMEOUT.as_secs()
                )
            })?;

        let Some(frame) = next else {
            break;
        };
        let msg = frame.map_err(|e| format!("WebSocket receive error: {e}"))?;
        match msg {
            Message::Binary(bin) => {
                if let Some(audio) = parse_binary_audio(&bin) {
                    got_audio = true;
                    events.push(EdgeTtsEvent::Audio(audio));
                }
            }
            Message::Text(text) => {
                let (headers, body) = split_protocol_message(&text);
                match headers.get("Path").map(String::as_str).unwrap_or("") {
                    "turn.end" => {
                        events.push(EdgeTtsEvent::TurnEnd);
                        break;
                    }
                    "audio.metadata" => {
                        events.extend(parse_word_boundaries(body));
                    }
                    _ => {}
                }
            }
            Message::Ping(data) => {
                let _ = ws.send(Message::Pong(data)).await;
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    // Drop WebSocket immediately after `turn.end` instead of blocking on a remote close handshake.
    drop(ws);

    if !got_audio {
        return Err("Edge TTS returned no audio frames.".to_string());
    }
    Ok(events)
}

pub fn map_speed_to_edge_rate(speed: &str) -> &'static str {
    match speed.trim().to_ascii_lowercase().as_str() {
        "beginner" => "-22%",
        "intermediate" => "-8%",
        "conversational" => "+6%",
        "fast" => "+22%",
        _ => "+0%",
    }
}

pub fn is_deprecated_edge_voice(voice: &str) -> bool {
    let trimmed = voice.trim();
    DEPRECATED_EDGE_VOICES
        .iter()
        .any(|deprecated| deprecated.eq_ignore_ascii_case(trimmed))
}

pub fn is_multilingual_edge_voice(voice: &str) -> bool {
    let trimmed = voice.trim();
    trimmed.len() > "MultilingualNeural".len()
        && trimmed[trimmed.len() - "MultilingualNeural".len()..]
            .eq_ignore_ascii_case("MultilingualNeural")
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
    if is_valid_edge_voice(trimmed) && !is_deprecated_edge_voice(trimmed) {
        trimmed
    } else if language.trim().eq_ignore_ascii_case("tr-en") {
        DEFAULT_EDGE_VOICE_TR
    } else {
        DEFAULT_EDGE_VOICE_EN
    }
}

fn is_retryable_edge_chunk_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("connection reset")
        || lower.contains("reset without closing handshake")
        || lower.contains("unexpected eof")
        || lower.contains("early eof")
        || lower.contains("broken pipe")
        || lower.contains("returned no audio frames")
        || lower.contains("websocket receive error")
        || lower.contains("failed to send speech.config")
        || lower.contains("failed to send ssml request")
        || lower.contains("connection closed")
        || lower.contains("os error 54")
        || lower.contains("os error 10054")
}

fn format_edge_chunk_error(chunk_index: usize, voice: &str, err: &str, attempts: usize) -> String {
    let multilingual_hint = if is_multilingual_edge_voice(voice) {
        " Try switching to a faster standard voice (Aria, Guy, Jenny, Ryan, or Sonia)."
    } else {
        ""
    };
    if attempts > 1 {
        format!(
            "Edge TTS failed on chunk {chunk_index} after {attempts} attempts: {err}.{multilingual_hint}"
        )
    } else {
        format!("Edge TTS failed on chunk {chunk_index}: {err}{multilingual_hint}")
    }
}

async fn synthesize_edge_chunk_with_retry(
    text: &str,
    voice: &str,
    rate: &str,
    lang: &str,
) -> Result<Vec<EdgeTtsEvent>, (String, usize)> {
    let mut attempt = 0usize;
    loop {
        attempt += 1;
        match synthesize_edge_chunk(text, voice, rate, lang).await {
            Ok(events) => return Ok(events),
            Err(err) => {
                if attempt <= EDGE_RETRY_BACKOFF_MS.len() && is_retryable_edge_chunk_error(&err) {
                    let delay_ms = EDGE_RETRY_BACKOFF_MS[attempt - 1];
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err((err, attempt));
            }
        }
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
    synthesize_edge_with_progress(voice, language, speed, chunks, None).await
}

pub async fn synthesize_edge_with_progress(
    voice: &str,
    language: &str,
    speed: &str,
    chunks: &[TextChunkMeta],
    on_progress: Option<ProgressCallback<'_>>,
) -> Result<SynthesizedAudio, TtsSynthError> {
    if chunks.is_empty() {
        return Err(TtsSynthError::ProviderError(
            "No text chunks provided for Edge TTS synthesis.".to_string(),
        ));
    }

    init_tls();

    let is_turkish = language.trim().eq_ignore_ascii_case("tr-en");
    let effective_voice = resolve_edge_voice(voice, language);

    let lang = resolve_edge_lang(effective_voice, is_turkish);
    let rate = map_speed_to_edge_rate(speed);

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
    let total_chunks = sanitized_chunks.len();
    let strip_for_concat = total_chunks > 1;

    if let Some(cb) = on_progress {
        cb(0, total_chunks);
    }

    let mut completed_chunks = 0usize;
    let mut ordered_results: Vec<(usize, usize, Vec<EdgeTtsEvent>)> =
        Vec::with_capacity(total_chunks);

    let mut pending = stream::iter(sanitized_chunks.into_iter().enumerate().map(
        |(pos, (chunk_index, text))| {
            let lang_ref = &lang;
            async move {
                let events = tokio::time::timeout(
                    Duration::from_secs(EDGE_CHUNK_TIMEOUT_SECS),
                    synthesize_edge_chunk_with_retry(&text, effective_voice, rate, lang_ref),
                )
                .await
                .map_err(|_| {
                    let hint = if is_multilingual_edge_voice(effective_voice) {
                        " Try switching to a faster standard voice (Aria, Guy, Jenny, Ryan, or Sonia)."
                    } else {
                        ""
                    };
                    TtsSynthError::ProviderError(format!(
                        "Edge TTS timed out after {EDGE_CHUNK_TIMEOUT_SECS}s on chunk {chunk_index}.{hint}"
                    ))
                })?
                .map_err(|(err, attempts)| {
                    TtsSynthError::ProviderError(format_edge_chunk_error(
                        chunk_index,
                        effective_voice,
                        &err,
                        attempts,
                    ))
                })?;
                Ok::<(usize, usize, Vec<EdgeTtsEvent>), TtsSynthError>((pos, chunk_index, events))
            }
        },
    ))
    .buffer_unordered(EDGE_MAX_CONCURRENT_CHUNKS);

    while let Some(result) = pending.next().await {
        let item = result?;
        completed_chunks += 1;
        if let Some(cb) = on_progress {
            cb(completed_chunks, total_chunks);
        }
        ordered_results.push(item);
    }

    ordered_results.sort_by_key(|(pos, _, _)| *pos);

    let mut mp3_bytes = Vec::new();
    let mut chunk_timings = Vec::with_capacity(chunks.len());
    let mut cumulative_sec = 0.0_f64;

    for (_, chunk_index, events) in ordered_results {
        let (chunk_mp3, timing) =
            collect_edge_chunk_events(events, chunk_index, cumulative_sec, strip_for_concat);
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
    events: Vec<EdgeTtsEvent>,
    chunk_index: usize,
    start_sec: f64,
    strip_for_concat: bool,
) -> (Vec<u8>, ChunkTiming) {
    let mut chunk_mp3 = Vec::new();
    let mut words = Vec::new();

    for event in events {
        match event {
            EdgeTtsEvent::Audio(frame) => {
                chunk_mp3.extend_from_slice(&frame);
            }
            EdgeTtsEvent::WordBoundary {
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
            EdgeTtsEvent::TurnEnd => {}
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
        assert_eq!(resolve_edge_lang("en-US-AriaNeural", false), "en-US");
        assert_eq!(resolve_edge_lang("en-US-AriaNeural", true), "en-US");
        assert_eq!(
            resolve_edge_lang("en-US-EmmaMultilingualNeural", false),
            "en-US"
        );
        assert_eq!(
            resolve_edge_lang("en-US-EmmaMultilingualNeural", true),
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
            EdgeTtsEvent::Audio(ten_frames),
            EdgeTtsEvent::WordBoundary {
                offset: 500_000,
                duration: 1_500_000,
                text: "Hello".to_string(),
            },
            EdgeTtsEvent::TurnEnd,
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

        let (mp3, timing) =
            collect_edge_chunk_events(vec![EdgeTtsEvent::Audio(junk)], 2, 1.0, true);
        assert!(mp3.is_empty());
        assert_eq!(timing.duration_sec, 0.0);
    }

    #[test]
    fn resolves_invalid_edge_voice_to_language_default() {
        assert!(is_valid_edge_voice("en-US-AriaNeural"));
        assert!(is_valid_edge_voice("tr-TR-AhmetNeural"));
        assert!(is_deprecated_edge_voice("en-US-AndrewMultilingualNeural"));
        assert!(is_deprecated_edge_voice("en-US-AvaMultilingualNeural"));
        assert!(!is_deprecated_edge_voice("en-US-AriaNeural"));
        assert!(is_multilingual_edge_voice("en-US-BrianMultilingualNeural"));
        assert!(is_multilingual_edge_voice("en-US-EmmaMultilingualNeural"));
        assert!(!is_multilingual_edge_voice("en-US-AriaNeural"));
        assert!(!is_valid_edge_voice("Kore"));
        assert!(!is_valid_edge_voice(""));
        assert!(!is_valid_edge_voice("   "));
        assert!(!is_valid_edge_voice("Neural"));
        assert!(!is_valid_edge_voice("-Neural"));
        assert!(!is_valid_edge_voice("en-US-Neural"));
        assert!(!is_valid_edge_voice("en-US-Bad VoiceNeural"));
        assert!(!is_valid_edge_voice("en-US-Bad<tag>Neural"));

        assert_eq!(resolve_edge_voice("Kore", "en-tr"), "en-US-AriaNeural");
        assert_eq!(
            resolve_edge_voice("en-US-AndrewMultilingualNeural", "en-tr"),
            "en-US-AriaNeural"
        );
        assert_eq!(
            resolve_edge_voice("en-US-AvaMultilingualNeural", "en-tr"),
            "en-US-AriaNeural"
        );
        assert_eq!(resolve_edge_voice("Kore", "tr-en"), "tr-TR-AhmetNeural");
        assert_eq!(resolve_edge_voice("Kore", "TR-EN"), "tr-TR-AhmetNeural");
        assert_eq!(
            resolve_edge_voice("  en-GB-RyanNeural  ", "en-tr"),
            "en-GB-RyanNeural"
        );
    }

    #[test]
    fn retry_classifier_matches_transient_disconnects_and_empty_audio() {
        assert!(is_retryable_edge_chunk_error(
            "WebSocket receive error: IO error: Connection reset by peer (os error 54)"
        ));
        assert!(is_retryable_edge_chunk_error(
            "WebSocket receive error: WebSocket protocol error: Connection reset without closing handshake"
        ));
        assert!(is_retryable_edge_chunk_error(
            "Edge TTS returned no audio frames."
        ));
        assert!(is_retryable_edge_chunk_error("unexpected eof"));
        assert!(!is_retryable_edge_chunk_error(
            "Edge TTS WebSocket handshake failed: HTTP error: 403"
        ));
        assert!(!is_retryable_edge_chunk_error("invalid voice"));
        assert!(
            format_edge_chunk_error(0, "en-US-EmmaMultilingualNeural", "EOF", 3)
                .contains("after 3 attempts")
        );
        assert!(
            format_edge_chunk_error(0, "en-US-EmmaMultilingualNeural", "EOF", 3).contains("Aria")
        );
    }

    #[test]
    fn empty_or_corrupt_mp3_discards_word_boundaries_and_returns_zero_duration() {
        let events = vec![
            EdgeTtsEvent::Audio(b"NOT_MPEG_DATA".to_vec()),
            EdgeTtsEvent::WordBoundary {
                offset: 1_000_000,
                duration: 5_000_000,
                text: "Ghost".to_string(),
            },
            EdgeTtsEvent::TurnEnd,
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

    #[test]
    fn sec_ms_gec_v2_matches_python_reference_vectors() {
        let vectors = [
            (
                0.0,
                "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6",
            ),
            (
                1_700_000_000.0,
                "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2",
            ),
            (
                1_729_800_000.0,
                "8107173D856CF6C9-AE346047BAF7B15B538EC19B99B8E6520519E1F4FAC723FC9E78F6D6DB0F1F40",
            ),
            (
                1_760_000_000.0,
                "6D50DDDB91812C33-DD68EFB01898B0750C9797D51A5FF93471DFDAE6888A1039D532CBDCCE54545D",
            ),
            (
                1_797_954_000.0,
                "1EC02B7BB0A64275-46F9757FDEFE0DCB8A42A348549FAC6F9685DAD40A3ADEA98C0E73F73E0F0456",
            ),
        ];

        for (ts, expected) in vectors {
            let actual = generate_sec_ms_gec_v2(ts);
            assert_eq!(actual, expected, "mismatch for timestamp {ts}");
            assert_eq!(actual.len(), 16 + 1 + 64);
        }
    }

    #[test]
    fn build_edge_ssml_escapes_text_and_attributes() {
        let ssml = build_edge_ssml(
            "A & B <tag> \"quote\" 'single'\x07",
            "en-US-AriaNeural",
            "+6%",
            "en-US",
        );
        assert!(ssml.contains("xml:lang='en-US'"));
        assert!(ssml.contains("name='en-US-AriaNeural'"));
        assert!(ssml.contains("rate='+6%'"));
        assert!(ssml.contains("A &amp; B &lt;tag&gt; &quot;quote&quot; &apos;single&apos;"));
        assert!(!ssml.contains('\x07'));
    }

    #[test]
    fn parses_binary_audio_and_protocol_messages() {
        let header = b"Content-Type:audio/mpeg\r\nPath:audio\r\n";
        let mut frame = (header.len() as u16).to_be_bytes().to_vec();
        frame.extend_from_slice(header);
        frame.extend_from_slice(&[0xFF, 0xF3, 0x64, 0xC4]);
        assert_eq!(
            parse_binary_audio(&frame),
            Some(vec![0xFF, 0xF3, 0x64, 0xC4])
        );

        let non_audio_header = b"Path:turn.start\r\n";
        let mut non_audio = (non_audio_header.len() as u16).to_be_bytes().to_vec();
        non_audio.extend_from_slice(non_audio_header);
        non_audio.extend_from_slice(b"{}");
        assert_eq!(parse_binary_audio(&non_audio), None);
        assert_eq!(parse_binary_audio(&[0x00, 0xFF, 0x01]), None);

        let (headers, body) = split_protocol_message(
            "Path:audio.metadata\r\nContent-Type:application/json; charset=utf-8\r\n\r\n\
             {\"Metadata\":[{\"Type\":\"WordBoundary\",\"Data\":{\"Offset\":100,\"Duration\":200,\"text\":{\"Text\":\"Merhaba\"}}},\
             {\"Type\":\"SentenceBoundary\",\"Data\":{\"Offset\":0,\"Duration\":0,\"text\":{\"Text\":\"ignore\"}}}]}",
        );
        assert_eq!(
            headers.get("Path").map(String::as_str),
            Some("audio.metadata")
        );
        let words = parse_word_boundaries(body);
        assert_eq!(
            words,
            vec![EdgeTtsEvent::WordBoundary {
                offset: 100,
                duration: 200,
                text: "Merhaba".to_string(),
            }]
        );
    }

    #[test]
    fn parses_rfc2822_server_date_skew() {
        let skew = parse_server_date_skew_secs("Tue, 22 Dec 2026 15:50:00 GMT", 1_797_954_500.0)
            .expect("valid RFC 2822 date");
        assert!((skew - 100.0).abs() < 1e-6);
        assert!(parse_server_date_skew_secs("not-a-date", 0.0).is_none());
    }

    #[test]
    fn clock_skew_cache_persists_across_reads_and_ignores_non_finite() {
        let previous = cached_clock_skew_secs();
        store_clock_skew_secs(12.345);
        assert!((cached_clock_skew_secs() - 12.345).abs() < 1e-3);
        store_clock_skew_secs(f64::NAN);
        store_clock_skew_secs(f64::INFINITY);
        assert!((cached_clock_skew_secs() - 12.345).abs() < 1e-3);
        store_clock_skew_secs(-4.25);
        assert!((cached_clock_skew_secs() - (-4.25)).abs() < 1e-3);
        store_clock_skew_secs(previous);
    }

    #[tokio::test]
    #[ignore = "requires live network access to speech.platform.bing.com"]
    async fn live_edge_tts_synthesis_succeeds() {
        let chunks = [TextChunkMeta {
            index: 0,
            text: "Hello from Kabin.".to_string(),
            start_char: 0,
            end_char: 17,
            weight: 1.0,
            start_sec: None,
            duration_sec: None,
            speech_start_sec: None,
            speech_end_sec: None,
            word_timings: None,
        }];
        let audio = synthesize_edge("en-US-AriaNeural", "en-tr", "intermediate", &chunks)
            .await
            .expect("live Edge TTS synthesis should succeed without 403");
        assert_eq!(audio.mime_type, "audio/mpeg");
        assert_eq!(audio.extension, "mp3");
        assert!(audio.bytes.len() > 1000, "expected valid MP3 bytes");
        assert_eq!(audio.chunk_timings.len(), 1);
        assert!(audio.chunk_timings[0].duration_sec > 0.3);
    }
}
