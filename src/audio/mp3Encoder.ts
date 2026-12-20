import { Mp3Encoder } from "@breezystack/lamejs";
import type { MixSettings } from "../types/app";
import type { Mp3WorkerRequest, Mp3WorkerResponse } from "./mp3Worker";
import { normalizeRms, resampleLinear, softLimit } from "./mixer";
import { uint8ToBase64 } from "./wavEncoder";

let nextWorkerRequestId = 1;

const MP3_BLOCK_SIZE = 1152;
const DEFAULT_KBPS = 128;
const SUPPORTED_SAMPLE_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000] as const;

export interface MixMp3RenderResult {
  mp3Bytes: Uint8Array;
  mp3Base64: string;
  durationSec: number;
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

function resolveSupportedSampleRate(sampleRate: number): number {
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

function resolveBitrate(sampleRate: number, kbps: number): number {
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
  const effectiveSamples =
    samples.length > 0 && targetRate !== Math.round(sampleRate)
      ? resampleLinear(samples, sampleRate, targetRate)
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

export function encodeStereoMp3(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS
): Uint8Array {
  const targetRate = resolveSupportedSampleRate(sampleRate);
  const needsResample = targetRate !== Math.round(sampleRate);

  const effectiveLeft =
    left.length > 0 && needsResample ? resampleLinear(left, sampleRate, targetRate) : left;
  const effectiveRight =
    right.length > 0 && needsResample ? resampleLinear(right, sampleRate, targetRate) : right;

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

  let mp3Bytes: Uint8Array;

  if (settings.stereoSplit) {
    const left = new Float32Array(totalLength);
    const right = new Float32Array(totalLength);

    for (let i = 0; i < totalLength; i++) {
      const o = i < origTrack.length ? origTrack[i] * origGain : 0;
      const tIdx = i - offsetSamples;
      const t = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] * transGain : 0;

      left[i] = softLimit(o * 0.85 + t * 0.65);
      right[i] = softLimit(o * 0.45 + t * 0.95);
    }

    mp3Bytes = encodeStereoMp3(left, right, targetRate, kbps);
  } else {
    const mono = new Float32Array(totalLength);

    for (let i = 0; i < totalLength; i++) {
      const o = i < origTrack.length ? origTrack[i] * origGain : 0;
      const tIdx = i - offsetSamples;
      const t = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] * transGain : 0;

      mono[i] = softLimit(o + t);
    }

    mp3Bytes = encodeMonoMp3(mono, targetRate, kbps);
  }

  const mp3Base64 = uint8ToBase64(mp3Bytes);
  const durationSec = totalLength / targetRate;

  return {
    mp3Bytes,
    mp3Base64,
    durationSec,
  };
}

function runMp3Worker(request: Mp3WorkerRequest): Promise<Mp3WorkerResponse> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./mp3Worker.ts", import.meta.url), {
      type: "module",
    });

    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };

    worker.onmessage = (event: MessageEvent<Mp3WorkerResponse>) => {
      cleanup();
      resolve(event.data);
    };

    worker.onerror = (event: ErrorEvent) => {
      cleanup();
      reject(new Error(event.message || "MP3 kodlayıcı worker hatası."));
    };

    worker.onmessageerror = () => {
      cleanup();
      reject(new Error("MP3 kodlayıcı yanıtı okunamadı."));
    };

    worker.postMessage(request);
  });
}

export async function encodeMixToMp3Async(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings,
  kbps = DEFAULT_KBPS
): Promise<MixMp3RenderResult> {
  if (typeof Worker === "undefined") {
    return encodeMixToMp3(
      original,
      originalSampleRate,
      translation,
      translationSampleRate,
      settings,
      kbps
    );
  }

  let response: Mp3WorkerResponse;
  try {
    response = await runMp3Worker({
      id: nextWorkerRequestId++,
      kind: "mix",
      original,
      originalSampleRate,
      translation,
      translationSampleRate,
      settings,
      kbps,
    });
  } catch {
    return encodeMixToMp3(
      original,
      originalSampleRate,
      translation,
      translationSampleRate,
      settings,
      kbps
    );
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mix") {
    throw new Error("Beklenmeyen MP3 kodlayıcı yanıtı.");
  }

  return {
    mp3Bytes: response.mp3Bytes,
    mp3Base64: response.mp3Base64,
    durationSec: response.durationSec,
  };
}

export async function encodeMonoMp3Async(
  samples: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS
): Promise<Uint8Array> {
  if (typeof Worker === "undefined") {
    return encodeMonoMp3(samples, sampleRate, kbps);
  }

  let response: Mp3WorkerResponse;
  try {
    response = await runMp3Worker({
      id: nextWorkerRequestId++,
      kind: "mono",
      samples,
      sampleRate,
      kbps,
    });
  } catch {
    return encodeMonoMp3(samples, sampleRate, kbps);
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mono") {
    throw new Error("Beklenmeyen MP3 kodlayıcı yanıtı.");
  }

  return response.mp3Bytes;
}
