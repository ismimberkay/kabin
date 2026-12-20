pub const DEFAULT_PCM_SAMPLE_RATE: u32 = 24_000;

pub fn pcm16_mono_to_wav(pcm_bytes: &[u8], sample_rate: u32) -> Vec<u8> {
    let aligned_len = pcm_bytes.len() - (pcm_bytes.len() % 2);
    let pcm = &pcm_bytes[..aligned_len];

    let num_channels: u16 = 1;
    let bits_per_sample: u16 = 16;
    let block_align: u16 = num_channels * (bits_per_sample / 8);
    let byte_rate: u32 = sample_rate.saturating_mul(u32::from(block_align));
    let data_size: u32 = u32::try_from(pcm.len()).unwrap_or(u32::MAX);
    let riff_size: u32 = 36u32.saturating_add(data_size);

    let mut wav = Vec::with_capacity(44 + pcm.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&num_channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&bits_per_sample.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.extend_from_slice(pcm);
    wav
}

pub fn concat_pcm16_with_pause(segments: &[Vec<u8>], sample_rate: u32, pause_ms: u32) -> Vec<u8> {
    if segments.is_empty() {
        return Vec::new();
    }

    let pause_samples = ((u64::from(sample_rate) * u64::from(pause_ms)) / 1000) as usize;
    let pause_bytes = pause_samples * 2;

    let total_audio: usize = segments.iter().map(|s| s.len() - (s.len() % 2)).sum();
    let total_pauses = pause_bytes.saturating_mul(segments.len().saturating_sub(1));

    let mut out = Vec::with_capacity(total_audio + total_pauses);
    for (idx, seg) in segments.iter().enumerate() {
        if idx > 0 && pause_bytes > 0 {
            out.resize(out.len() + pause_bytes, 0);
        }
        let aligned_len = seg.len() - (seg.len() % 2);
        out.extend_from_slice(&seg[..aligned_len]);
    }
    out
}

pub fn parse_pcm_sample_rate(mime_type: &str) -> u32 {
    for part in mime_type.split(';').skip(1) {
        if let Some((key, value)) = part.split_once('=') {
            if key.trim().eq_ignore_ascii_case("rate") {
                if let Ok(rate) = value.trim().parse::<u32>() {
                    if rate > 0 {
                        return rate;
                    }
                }
            }
        }
    }
    DEFAULT_PCM_SAMPLE_RATE
}

pub(crate) fn extract_wav_pcm(bytes: &[u8]) -> Option<(Vec<u8>, Option<u32>)> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }

    let mut offset = 12usize;
    let mut sample_rate = None;

    while offset + 8 <= bytes.len() {
        let chunk_id = &bytes[offset..offset + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let data_start = offset + 8;

        if chunk_id == b"fmt " && data_start + 8 <= bytes.len() {
            let sr = u32::from_le_bytes([
                bytes[data_start + 4],
                bytes[data_start + 5],
                bytes[data_start + 6],
                bytes[data_start + 7],
            ]);
            if sr > 0 {
                sample_rate = Some(sr);
            }
        } else if chunk_id == b"data" {
            let data_end = data_start.saturating_add(chunk_size).min(bytes.len());
            return Some((bytes[data_start..data_end].to_vec(), sample_rate));
        }

        let padded_size = chunk_size + (chunk_size % 2);
        offset = match data_start.checked_add(padded_size) {
            Some(next) if next > offset => next,
            _ => break,
        };
    }

    Some((bytes[44..].to_vec(), sample_rate))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_44_byte_wav_header() {
        let pcm = vec![0x01, 0x02, 0x03, 0x04];
        let wav = pcm16_mono_to_wav(&pcm, 24_000);

        assert_eq!(wav.len(), 48);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[4..8].try_into().unwrap()), 40);
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u16::from_le_bytes(wav[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(wav[22..24].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 24_000);
        assert_eq!(u32::from_le_bytes(wav[28..32].try_into().unwrap()), 48_000);
        assert_eq!(u16::from_le_bytes(wav[32..34].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(wav[34..36].try_into().unwrap()), 16);
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 4);
        assert_eq!(&wav[44..], &pcm[..]);
    }

    #[test]
    fn concatenates_segments_with_silence_padding() {
        let seg1 = vec![1u8, 2, 3, 4];
        let seg2 = vec![5u8, 6];
        let combined = concat_pcm16_with_pause(&[seg1, seg2], 1_000, 10);

        assert_eq!(combined.len(), 4 + 20 + 2);
        assert_eq!(&combined[0..4], &[1, 2, 3, 4]);
        assert!(combined[4..24].iter().all(|&b| b == 0));
        assert_eq!(&combined[24..26], &[5, 6]);
    }

    #[test]
    fn parses_sample_rate_from_mime_type() {
        assert_eq!(parse_pcm_sample_rate("audio/pcm;rate=24000"), 24_000);
        assert_eq!(
            parse_pcm_sample_rate("audio/L16; codec=pcm; rate = 16000"),
            16_000
        );
        assert_eq!(parse_pcm_sample_rate("audio/pcm"), 24_000);
        assert_eq!(parse_pcm_sample_rate("audio/pcm;rate=0"), 24_000);
    }

    #[test]
    fn extracts_pcm_from_wav_roundtrip() {
        let pcm = vec![10u8, 20, 30, 40, 50, 60];
        let wav = pcm16_mono_to_wav(&pcm, 16_000);
        let (extracted, rate) = extract_wav_pcm(&wav).unwrap();

        assert_eq!(extracted, pcm);
        assert_eq!(rate, Some(16_000));
    }
}
