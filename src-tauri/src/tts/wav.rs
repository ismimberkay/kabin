pub const DEFAULT_PCM_SAMPLE_RATE: u32 = 24_000;
pub const MIN_PCM_SAMPLE_RATE: u32 = 8_000;
pub const MAX_PCM_SAMPLE_RATE: u32 = 192_000;
const MAX_CONCAT_PAUSE_MS: u32 = 10_000;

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

    let effective_rate = sample_rate.min(MAX_PCM_SAMPLE_RATE);
    let effective_pause_ms = pause_ms.min(MAX_CONCAT_PAUSE_MS);
    let pause_samples_u64 = (u64::from(effective_rate) * u64::from(effective_pause_ms)) / 1000;
    let pause_bytes =
        usize::try_from(pause_samples_u64.saturating_mul(2)).unwrap_or(usize::MAX / 2);

    let total_audio = segments
        .iter()
        .fold(0usize, |acc, s| acc.saturating_add(s.len() - (s.len() % 2)));
    let total_pauses = pause_bytes.saturating_mul(segments.len().saturating_sub(1));

    let fade_samples = usize::try_from((u64::from(effective_rate) * 3) / 1000).unwrap_or(0);
    let multi = segments.len() > 1;

    let mut out = Vec::with_capacity(total_audio.saturating_add(total_pauses));
    for (idx, seg) in segments.iter().enumerate() {
        if idx > 0 && pause_bytes > 0 {
            out.resize(out.len() + pause_bytes, 0);
        }
        let aligned_len = seg.len() - (seg.len() % 2);
        let seg_start = out.len();
        out.extend_from_slice(&seg[..aligned_len]);

        let seg_samples = aligned_len / 2;
        if multi && fade_samples > 0 && seg_samples >= fade_samples.saturating_mul(4) {
            if idx > 0 {
                for s in 0..fade_samples {
                    let byte_idx = seg_start + s * 2;
                    let val = i16::from_le_bytes([out[byte_idx], out[byte_idx + 1]]) as f32;
                    let gain = (s as f32) / (fade_samples as f32);
                    let scaled =
                        (val * gain).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
                    let b = scaled.to_le_bytes();
                    out[byte_idx] = b[0];
                    out[byte_idx + 1] = b[1];
                }
            }
            if idx + 1 < segments.len() {
                for s in 0..fade_samples {
                    let sample_pos = seg_samples - fade_samples + s;
                    let byte_idx = seg_start + sample_pos * 2;
                    let val = i16::from_le_bytes([out[byte_idx], out[byte_idx + 1]]) as f32;
                    let gain = ((fade_samples - 1 - s) as f32) / (fade_samples as f32);
                    let scaled =
                        (val * gain).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
                    let b = scaled.to_le_bytes();
                    out[byte_idx] = b[0];
                    out[byte_idx + 1] = b[1];
                }
            }
        }
    }
    out
}

pub fn parse_pcm_sample_rate(mime_type: &str) -> u32 {
    for part in mime_type.split(';').skip(1) {
        if let Some((key, value)) = part.split_once('=') {
            if key.trim().eq_ignore_ascii_case("rate") {
                if let Ok(rate) = value.trim().parse::<u32>() {
                    if (MIN_PCM_SAMPLE_RATE..=MAX_PCM_SAMPLE_RATE).contains(&rate) {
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
    let mut fmt_info: Option<(u16, u32)> = None;
    let mut data_slice: Option<&[u8]> = None;

    while offset + 8 <= bytes.len() {
        let chunk_id = &bytes[offset..offset + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let data_start = offset + 8;

        if chunk_id == b"fmt " {
            if chunk_size < 16 || data_start + 16 > bytes.len() {
                return None;
            }
            let audio_format = u16::from_le_bytes([bytes[data_start], bytes[data_start + 1]]);
            let num_channels = u16::from_le_bytes([bytes[data_start + 2], bytes[data_start + 3]]);
            let sr = u32::from_le_bytes([
                bytes[data_start + 4],
                bytes[data_start + 5],
                bytes[data_start + 6],
                bytes[data_start + 7],
            ]);
            let bits_per_sample =
                u16::from_le_bytes([bytes[data_start + 14], bytes[data_start + 15]]);

            if audio_format != 1
                || bits_per_sample != 16
                || !(1..=2).contains(&num_channels)
                || !(MIN_PCM_SAMPLE_RATE..=MAX_PCM_SAMPLE_RATE).contains(&sr)
            {
                return None;
            }
            fmt_info = Some((num_channels, sr));
        } else if chunk_id == b"data" {
            let data_end = data_start.saturating_add(chunk_size).min(bytes.len());
            data_slice = Some(&bytes[data_start..data_end]);
            if fmt_info.is_some() {
                break;
            }
        }

        let padded_size = chunk_size.saturating_add(chunk_size % 2);
        offset = match data_start.checked_add(padded_size) {
            Some(next) if next > offset => next,
            _ => break,
        };
    }

    let (num_channels, sample_rate) = fmt_info?;
    let raw_data = data_slice?;

    let pcm = match num_channels {
        1 => {
            let aligned = raw_data.len() - (raw_data.len() % 2);
            raw_data[..aligned].to_vec()
        }
        2 => {
            let frame_count = raw_data.len() / 4;
            let mut mono = Vec::with_capacity(frame_count * 2);
            #[allow(clippy::chunks_exact_to_as_chunks)]
            for frame in raw_data.chunks_exact(4) {
                let left = i16::from_le_bytes([frame[0], frame[1]]) as i32;
                let right = i16::from_le_bytes([frame[2], frame[3]]) as i32;
                let avg = ((left + right) / 2) as i16;
                mono.extend_from_slice(&avg.to_le_bytes());
            }
            mono
        }
        _ => return None,
    };

    Some((pcm, Some(sample_rate)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_44_byte_wav_header() {
        let pcm = [0x01, 0x02, 0x03, 0x04];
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

    #[test]
    fn rejects_non_pcm_non_16bit_and_missing_data_wav() {
        let pcm = [10u8, 20, 30, 40];
        let mut float_wav = pcm16_mono_to_wav(&pcm, 24_000);
        float_wav[20] = 3;
        float_wav[21] = 0;
        assert!(extract_wav_pcm(&float_wav).is_none());

        let mut bit8_wav = pcm16_mono_to_wav(&pcm, 24_000);
        bit8_wav[34] = 8;
        bit8_wav[35] = 0;
        assert!(extract_wav_pcm(&bit8_wav).is_none());

        let mut no_data_wav = Vec::new();
        no_data_wav.extend_from_slice(b"RIFF");
        no_data_wav.extend_from_slice(&44u32.to_le_bytes());
        no_data_wav.extend_from_slice(b"WAVE");
        no_data_wav.extend_from_slice(b"fmt ");
        no_data_wav.extend_from_slice(&16u32.to_le_bytes());
        no_data_wav.extend_from_slice(&1u16.to_le_bytes());
        no_data_wav.extend_from_slice(&1u16.to_le_bytes());
        no_data_wav.extend_from_slice(&24_000u32.to_le_bytes());
        no_data_wav.extend_from_slice(&48_000u32.to_le_bytes());
        no_data_wav.extend_from_slice(&2u16.to_le_bytes());
        no_data_wav.extend_from_slice(&16u16.to_le_bytes());
        no_data_wav.extend_from_slice(b"JUNK");
        no_data_wav.extend_from_slice(&8u32.to_le_bytes());
        no_data_wav.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        assert!(extract_wav_pcm(&no_data_wav).is_none());
    }

    #[test]
    fn downmixes_stereo_pcm16_wav_to_mono() {
        let mut stereo_wav = Vec::new();
        let stereo_data: Vec<u8> = [1000i16, 3000i16, -2000i16, -4000i16]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        stereo_wav.extend_from_slice(b"RIFF");
        stereo_wav.extend_from_slice(&(36u32 + stereo_data.len() as u32).to_le_bytes());
        stereo_wav.extend_from_slice(b"WAVE");
        stereo_wav.extend_from_slice(b"fmt ");
        stereo_wav.extend_from_slice(&16u32.to_le_bytes());
        stereo_wav.extend_from_slice(&1u16.to_le_bytes());
        stereo_wav.extend_from_slice(&2u16.to_le_bytes());
        stereo_wav.extend_from_slice(&24_000u32.to_le_bytes());
        stereo_wav.extend_from_slice(&96_000u32.to_le_bytes());
        stereo_wav.extend_from_slice(&4u16.to_le_bytes());
        stereo_wav.extend_from_slice(&16u16.to_le_bytes());
        stereo_wav.extend_from_slice(b"data");
        stereo_wav.extend_from_slice(&(stereo_data.len() as u32).to_le_bytes());
        stereo_wav.extend_from_slice(&stereo_data);

        let (mono, rate) = extract_wav_pcm(&stereo_wav).unwrap();
        assert_eq!(rate, Some(24_000));
        let expected: Vec<u8> = [2000i16, -3000i16]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        assert_eq!(mono, expected);
    }

    #[test]
    fn enforces_sample_rate_bounds_in_wav_extract_mime_parse_and_concat() {
        assert_eq!(parse_pcm_sample_rate("audio/pcm;rate=8000"), 8_000);
        assert_eq!(parse_pcm_sample_rate("audio/pcm;rate=192000"), 192_000);
        assert_eq!(
            parse_pcm_sample_rate("audio/pcm;rate=7999"),
            DEFAULT_PCM_SAMPLE_RATE
        );
        assert_eq!(
            parse_pcm_sample_rate("audio/pcm;rate=192001"),
            DEFAULT_PCM_SAMPLE_RATE
        );
        assert_eq!(
            parse_pcm_sample_rate("audio/pcm;rate=4294967295"),
            DEFAULT_PCM_SAMPLE_RATE
        );

        let pcm = [0x10u8, 0x20, 0x30, 0x40];
        assert!(extract_wav_pcm(&pcm16_mono_to_wav(&pcm, MIN_PCM_SAMPLE_RATE)).is_some());
        assert!(extract_wav_pcm(&pcm16_mono_to_wav(&pcm, MAX_PCM_SAMPLE_RATE)).is_some());
        assert!(extract_wav_pcm(&pcm16_mono_to_wav(&pcm, MIN_PCM_SAMPLE_RATE - 1)).is_none());
        assert!(extract_wav_pcm(&pcm16_mono_to_wav(&pcm, MAX_PCM_SAMPLE_RATE + 1)).is_none());
        assert!(extract_wav_pcm(&pcm16_mono_to_wav(&pcm, u32::MAX)).is_none());

        let seg1 = vec![1u8, 2, 3, 4];
        let seg2 = vec![5u8, 6, 7, 8];
        let clamped = concat_pcm16_with_pause(&[seg1.clone(), seg2.clone()], u32::MAX, 100);
        let expected_max = concat_pcm16_with_pause(&[seg1, seg2], MAX_PCM_SAMPLE_RATE, 100);
        assert_eq!(clamped.len(), expected_max.len());
    }
}
