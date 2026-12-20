import { Mp3Encoder } from "@breezystack/lamejs";
import type { MixSettings } from "../types/app";
import { mixToPcm, resampleAudio, resolveOfflineMixSampleRate } from "./mixer";
import { uint8ToBase64 } from "./wavEncoder";

const MP3_BLOCK_SIZE = 1152;
const DEFAULT_KBPS = 128;
const SUPPORTED_SAMPLE_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000] as const;

export interface MixMp3RenderResult {
  mp3Bytes: Uint8Array;
  mp3Base64: string;
  durationSec: number;
}

export interface MonoMp3RenderResult {
  mp3Bytes: Uint8Array;
  mp3Base64: string;
}

function floatToInt16(sample: number): number {
  const finite = Number.isFinite(sample) ? sample : 0;
  const clamped = Math.max(-1, Math.min(1, finite));
  const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function floatArrayToInt16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    pcm[i] = floatToInt16(samples[i]);
  }
  return pcm;
}

export function resolveSupportedSampleRate(sampleRate: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 44100;
  }
  const rounded = Math.round(sampleRate);
  for (const rate of SUPPORTED_SAMPLE_RATES) {
    if (rate === rounded) {
      return rate;
    }
  }
  let nearest: number = SUPPORTED_SAMPLE_RATES[0];
  let bestDiff = Math.abs(rounded - nearest);
  for (let i = 1; i < SUPPORTED_SAMPLE_RATES.length; i++) {
    const candidate = SUPPORTED_SAMPLE_RATES[i];
    const diff = Math.abs(rounded - candidate);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = candidate;
    }
  }
  return nearest;
}

export function resolveBitrate(sampleRate: number, kbps: number): number {
  const requested = Number.isFinite(kbps) && kbps > 0 ? Math.round(kbps) : DEFAULT_KBPS;
  if (sampleRate <= 12000) {
    return Math.min(64, Math.max(8, requested));
  }
  if (sampleRate <= 24000) {
    return Math.min(160, Math.max(16, requested));
  }
  return Math.min(320, Math.max(32, requested));
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (let i = 0; i < chunks.length; i++) {
    totalLength += chunks[i].length;
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    output.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return output;
}

export function encodeMonoMp3(
  samples: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS
): Uint8Array {
  const targetRate = resolveSupportedSampleRate(sampleRate);
  const needsResample =
    Number.isFinite(sampleRate) && sampleRate > 0 && targetRate !== Math.round(sampleRate);
  const effectiveSamples =
    samples.length > 0 && needsResample
      ? resampleAudio(samples, sampleRate, targetRate)
      : samples;

  const bitrate = resolveBitrate(targetRate, kbps);
  const encoder = new Mp3Encoder(1, targetRate, bitrate);
  const pcm = floatArrayToInt16(effectiveSamples);
  const chunks: Uint8Array[] = [];

  for (let i = 0; i < pcm.length; i += MP3_BLOCK_SIZE) {
    const slice = pcm.subarray(i, Math.min(i + MP3_BLOCK_SIZE, pcm.length));
    const encoded = encoder.encodeBuffer(slice);
    if (encoded.length > 0) {
      chunks.push(new Uint8Array(encoded));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    chunks.push(new Uint8Array(flushed));
  }

  return concatChunks(chunks);
}

export function encodeMonoMp3WithBase64(
  samples: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS
): MonoMp3RenderResult {
  const mp3Bytes = encodeMonoMp3(samples, sampleRate, kbps);
  return {
    mp3Bytes,
    mp3Base64: uint8ToBase64(mp3Bytes),
  };
}

export function encodeStereoMp3(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS
): Uint8Array {
  const targetRate = resolveSupportedSampleRate(sampleRate);
  const needsResample =
    Number.isFinite(sampleRate) && sampleRate > 0 && targetRate !== Math.round(sampleRate);

  const effectiveLeft =
    left.length > 0 && needsResample ? resampleAudio(left, sampleRate, targetRate) : left;
  const effectiveRight =
    right.length > 0 && needsResample ? resampleAudio(right, sampleRate, targetRate) : right;

  const frameCount = Math.max(effectiveLeft.length, effectiveRight.length);
  const leftPcm = new Int16Array(frameCount);
  const rightPcm = new Int16Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    leftPcm[i] = i < effectiveLeft.length ? floatToInt16(effectiveLeft[i]) : 0;
    rightPcm[i] = i < effectiveRight.length ? floatToInt16(effectiveRight[i]) : 0;
  }

  const bitrate = resolveBitrate(targetRate, kbps);
  const encoder = new Mp3Encoder(2, targetRate, bitrate);
  const chunks: Uint8Array[] = [];

  for (let i = 0; i < frameCount; i += MP3_BLOCK_SIZE) {
    const end = Math.min(i + MP3_BLOCK_SIZE, frameCount);
    const leftSlice = leftPcm.subarray(i, end);
    const rightSlice = rightPcm.subarray(i, end);
    const encoded = encoder.encodeBuffer(leftSlice, rightSlice);
    if (encoded.length > 0) {
      chunks.push(new Uint8Array(encoded));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    chunks.push(new Uint8Array(flushed));
  }

  return concatChunks(chunks);
}

export function encodeMixToMp3(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings,
  kbps = DEFAULT_KBPS
): MixMp3RenderResult {
  const cappedRate = resolveOfflineMixSampleRate(originalSampleRate, translationSampleRate);
  const mp3Rate = resolveSupportedSampleRate(cappedRate);

  const mixed = mixToPcm(
    original,
    originalSampleRate,
    translation,
    translationSampleRate,
    settings,
    mp3Rate
  );

  const mp3Bytes =
    mixed.channels === 2 && mixed.left && mixed.right
      ? encodeStereoMp3(mixed.left, mixed.right, mixed.sampleRate, kbps)
      : encodeMonoMp3(mixed.mono ?? new Float32Array(0), mixed.sampleRate, kbps);

  const mp3Base64 = uint8ToBase64(mp3Bytes);

  return {
    mp3Bytes,
    mp3Base64,
    durationSec: mixed.durationSec,
  };
}
