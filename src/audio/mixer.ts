import type { MixSettings } from "../types/app";
import type { MixRenderResult } from "./types";
import { encodeMonoWav, encodeStereoWav, uint8ToBase64 } from "./wavEncoder";

const SOFT_LIMIT_THRESHOLD = 0.92;
const SOFT_LIMIT_HEADROOM = 1 - SOFT_LIMIT_THRESHOLD;
const MAX_NORMALIZE_GAIN = 6.0;
const SILENCE_RMS_EPSILON = 1e-8;

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }

  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }

  return Math.sqrt(sumSq / samples.length);
}

export function normalizeRms(samples: Float32Array, targetRms = 0.14): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }

  const rms = computeRms(samples);
  if (rms <= SILENCE_RMS_EPSILON || targetRms <= 0) {
    return new Float32Array(samples);
  }

  const gain = Math.min(MAX_NORMALIZE_GAIN, targetRms / rms);
  const output = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    output[i] = samples[i] * gain;
  }

  return output;
}

export function softLimit(sample: number): number {
  if (!Number.isFinite(sample)) {
    return 0;
  }

  const abs = Math.abs(sample);
  if (abs <= SOFT_LIMIT_THRESHOLD) {
    return sample;
  }

  const excess = abs - SOFT_LIMIT_THRESHOLD;
  const limited =
    SOFT_LIMIT_THRESHOLD + SOFT_LIMIT_HEADROOM * Math.tanh(excess / SOFT_LIMIT_HEADROOM);
  return sample < 0 ? -limited : limited;
}

export function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }

  if (fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return new Float32Array(samples);
  }

  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length * (toRate / fromRate)));
  const output = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const frac = srcPos - idx0;
    const idx1 = Math.min(idx0 + 1, samples.length - 1);
    const s0 = idx0 < samples.length ? samples[idx0] : 0;
    const s1 = samples[idx1];
    output[i] = s0 + (s1 - s0) * frac;
  }

  return output;
}

export function mixTracksOffline(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings
): MixRenderResult {
  const targetRate = Math.max(originalSampleRate, translationSampleRate, 1);

  const origResampled = resampleLinear(original, originalSampleRate, targetRate);
  const transResampled = resampleLinear(translation, translationSampleRate, targetRate);

  const origTrack = settings.normalize ? normalizeRms(origResampled) : origResampled;
  const transTrack = settings.normalize ? normalizeRms(transResampled) : transResampled;

  const offsetSamples = Math.round((settings.syncOffsetMs / 1000) * targetRate);
  const translationEnd = Math.max(0, transTrack.length + offsetSamples);
  const totalLength = Math.max(origTrack.length, translationEnd);

  const origGain = settings.originalGain;
  const transGain = settings.translationGain;

  let peakLevel = 0;
  let wavBytes: Uint8Array;

  if (settings.stereoSplit) {
    const left = new Float32Array(totalLength);
    const right = new Float32Array(totalLength);

    for (let i = 0; i < totalLength; i++) {
      const o = i < origTrack.length ? origTrack[i] * origGain : 0;
      const tIdx = i - offsetSamples;
      const t = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] * transGain : 0;

      const l = softLimit(o * 0.85 + t * 0.65);
      const r = softLimit(o * 0.45 + t * 0.95);

      left[i] = l;
      right[i] = r;

      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > peakLevel) {
        peakLevel = absL;
      }
      if (absR > peakLevel) {
        peakLevel = absR;
      }
    }

    wavBytes = encodeStereoWav(left, right, targetRate);
  } else {
    const mono = new Float32Array(totalLength);

    for (let i = 0; i < totalLength; i++) {
      const o = i < origTrack.length ? origTrack[i] * origGain : 0;
      const tIdx = i - offsetSamples;
      const t = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] * transGain : 0;

      const mixed = softLimit(o + t);
      mono[i] = mixed;

      const absM = Math.abs(mixed);
      if (absM > peakLevel) {
        peakLevel = absM;
      }
    }

    wavBytes = encodeMonoWav(mono, targetRate);
  }

  const wavBase64 = uint8ToBase64(wavBytes);
  const durationSec = totalLength / targetRate;

  return {
    wavBytes,
    wavBase64,
    durationSec,
    peakLevel,
  };
}

export function extractWaveformPeaks(samples: Float32Array, buckets = 120): number[] {
  if (buckets <= 0) {
    return [];
  }

  if (samples.length === 0) {
    return new Array<number>(buckets).fill(0);
  }

  const peaks = new Array<number>(buckets);

  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * samples.length) / buckets);
    const end = Math.floor(((b + 1) * samples.length) / buckets);

    let peak = 0;
    if (end <= start) {
      const idx = Math.min(start, samples.length - 1);
      peak = Math.abs(samples[idx]);
    } else {
      for (let i = start; i < end; i++) {
        const abs = Math.abs(samples[i]);
        if (abs > peak) {
          peak = abs;
        }
      }
    }

    peaks[b] = Math.max(0, Math.min(1, Number.isFinite(peak) ? peak : 0));
  }

  return peaks;
}

export function extractTimelineWaveformPeaks(
  samples: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  buckets = 120,
  offsetSec = 0
): number[] {
  if (buckets <= 0) {
    return [];
  }

  if (
    samples.length === 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(totalDurationSec) ||
    totalDurationSec <= 0
  ) {
    return new Array<number>(buckets).fill(0);
  }

  const safeOffsetSec = Number.isFinite(offsetSec) ? offsetSec : 0;
  const peaks = new Array<number>(buckets);

  for (let b = 0; b < buckets; b++) {
    const bucketStartSec = (b / buckets) * totalDurationSec;
    const bucketEndSec = ((b + 1) / buckets) * totalDurationSec;
    const trackStartSec = bucketStartSec - safeOffsetSec;
    const trackEndSec = bucketEndSec - safeOffsetSec;

    const rawStart = Math.floor(trackStartSec * sampleRate);
    const rawEnd = Math.ceil(trackEndSec * sampleRate);

    if (rawEnd <= 0 || rawStart >= samples.length) {
      peaks[b] = 0;
      continue;
    }

    const start = Math.max(0, rawStart);
    const end = Math.min(samples.length, Math.max(start + 1, rawEnd));

    let peak = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      if (!Number.isFinite(s)) {
        continue;
      }
      const abs = Math.abs(s);
      if (abs > peak) {
        peak = abs;
      }
    }

    peaks[b] = Math.max(0, Math.min(1, peak));
  }

  return peaks;
}
