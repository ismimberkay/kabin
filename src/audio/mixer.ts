import { getCatalog } from "../i18n/runtime";
import type { MixSettings } from "../types/app";
import type { MixWorkerRequest, MixWorkerResponse } from "./mixWorker";
import type { AudioWorkerOptions, MixRenderResult } from "./types";
import { encodeMonoWav, encodeStereoWav, uint8ToBase64 } from "./wavEncoder";

const SOFT_LIMIT_THRESHOLD = 0.92;
const SOFT_LIMIT_HEADROOM = 1 - SOFT_LIMIT_THRESHOLD;
const MAX_NORMALIZE_GAIN = 6.0;
const SILENCE_RMS_EPSILON = 1e-8;
const SINC_PHASE_STEPS = 64;
const DEFAULT_MIX_WORKER_TIMEOUT_MS = 120000;

export const STEREO_SPLIT_ORIGINAL_PAN = -0.45;
export const STEREO_SPLIT_TRANSLATION_PAN = 0.25;
export const MAX_OFFLINE_MIX_SAMPLE_RATE = 48000;
export const SOFT_LIMIT_DRIVE_HEADROOM = 4;

let nextMixWorkerRequestId = 1;

export interface MixedPcmResult {
  sampleRate: number;
  channels: 1 | 2;
  mono?: Float32Array;
  left?: Float32Array;
  right?: Float32Array;
  frameCount: number;
  durationSec: number;
  peakLevel: number;
}

function createAbortError(): Error {
  const err = new Error(getCatalog().audio.mixAborted);
  err.name = "AbortError";
  return err;
}

function createTimeoutError(): Error {
  const err = new Error(getCatalog().audio.mixTimeout);
  err.name = "TimeoutError";
  return err;
}

function createWorkerBootstrapError(cause: unknown): Error {
  const message =
    cause instanceof Error ? cause.message : getCatalog().audio.mixEngineInitFailed;
  const err = new Error(message);
  err.name = "WorkerBootstrapError";
  return err;
}

function computeNormalizeGain(samples: Float32Array, targetRms = 0.14): number {
  if (samples.length === 0 || !Number.isFinite(targetRms) || targetRms <= 0) {
    return 1;
  }
  const rms = computeRms(samples);
  if (!Number.isFinite(rms) || rms <= SILENCE_RMS_EPSILON) {
    return 1;
  }
  return Math.min(MAX_NORMALIZE_GAIN, targetRms / rms);
}

export function computeEqualPowerPanGains(pan: number): { left: number; right: number } {
  const clamped = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
  const x = (clamped + 1) * 0.5;
  const angle = x * (Math.PI * 0.5);
  return {
    left: Math.cos(angle),
    right: Math.sin(angle),
  };
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }

  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) {
      continue;
    }
    sumSq += s * s;
  }

  return Math.sqrt(sumSq / samples.length);
}

export function normalizeRms(samples: Float32Array, targetRms = 0.14): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }

  const rms = computeRms(samples);
  if (!Number.isFinite(rms) || rms <= SILENCE_RMS_EPSILON || !Number.isFinite(targetRms) || targetRms <= 0) {
    const copy = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      copy[i] = Number.isFinite(s) ? s : 0;
    }
    return copy;
  }

  const gain = Math.min(MAX_NORMALIZE_GAIN, targetRms / rms);
  const output = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    output[i] = Number.isFinite(s) ? s * gain : 0;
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

export function createSoftLimitCurve(
  sampleCount = 4097,
  maxInput = SOFT_LIMIT_DRIVE_HEADROOM
): Float32Array {
  const safeCount = Math.max(3, Math.round(sampleCount));
  const safeDrive = Number.isFinite(maxInput) && maxInput > 0 ? maxInput : SOFT_LIMIT_DRIVE_HEADROOM;
  const curve = new Float32Array(safeCount);
  const denom = safeCount - 1;
  for (let i = 0; i < safeCount; i++) {
    const normalized = (i / denom) * 2 - 1;
    curve[i] = softLimit(normalized * safeDrive);
  }
  return curve;
}

function downsampleWindowedSinc(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length * (toRate / fromRate)));
  const output = new Float32Array(outLength);

  const halfWidth = Math.min(48, Math.max(8, Math.ceil(6 * ratio)));
  const taps = halfWidth * 2 + 1;
  const cutoff = 0.45 * (toRate / fromRate);
  const windowRadius = halfWidth + 1;
  const kernelTable = new Float32Array(SINC_PHASE_STEPS * taps);

  for (let phase = 0; phase < SINC_PHASE_STEPS; phase++) {
    const frac = phase / SINC_PHASE_STEPS;
    const rowOffset = phase * taps;
    let weightSum = 0;

    for (let k = -halfWidth; k <= halfWidth; k++) {
      const d = frac - k;
      const u = (d + windowRadius) / (2 * windowRadius);
      const win =
        u <= 0 || u >= 1
          ? 0
          : 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
      const x = 2 * cutoff * d;
      const sinc = Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const coeff = win * sinc * (2 * cutoff);
      kernelTable[rowOffset + (k + halfWidth)] = coeff;
      weightSum += coeff;
    }

    if (weightSum > 1e-12) {
      const inv = 1 / weightSum;
      for (let t = 0; t < taps; t++) {
        kernelTable[rowOffset + t] *= inv;
      }
    }
  }

  const lastIdx = samples.length - 1;
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const baseIdx = Math.floor(srcPos);
    const phase = Math.min(SINC_PHASE_STEPS - 1, Math.floor((srcPos - baseIdx) * SINC_PHASE_STEPS));
    const rowOffset = phase * taps;
    let acc = 0;

    if (baseIdx >= halfWidth && baseIdx + halfWidth <= lastIdx) {
      const startIdx = baseIdx - halfWidth;
      for (let t = 0; t < taps; t++) {
        acc += samples[startIdx + t] * kernelTable[rowOffset + t];
      }
    } else {
      for (let k = -halfWidth; k <= halfWidth; k++) {
        const idx = baseIdx + k;
        const clampedIdx = idx < 0 ? 0 : idx > lastIdx ? lastIdx : idx;
        acc += samples[clampedIdx] * kernelTable[rowOffset + (k + halfWidth)];
      }
    }

    output[i] = acc;
  }

  return output;
}

export function resampleAudio(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }

  if (
    !Number.isFinite(fromRate) ||
    !Number.isFinite(toRate) ||
    fromRate === toRate ||
    fromRate <= 0 ||
    toRate <= 0
  ) {
    return new Float32Array(samples);
  }

  if (toRate < fromRate) {
    return downsampleWindowedSinc(samples, fromRate, toRate);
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

export function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  return resampleAudio(samples, fromRate, toRate);
}

export function resolveOfflineMixSampleRate(
  originalSampleRate: number,
  translationSampleRate: number,
  targetSampleRate?: number
): number {
  if (typeof targetSampleRate === "number" && Number.isFinite(targetSampleRate) && targetSampleRate > 0) {
    return Math.round(targetSampleRate);
  }
  const safeOrig = Number.isFinite(originalSampleRate) && originalSampleRate > 0 ? originalSampleRate : 0;
  const safeTrans =
    Number.isFinite(translationSampleRate) && translationSampleRate > 0 ? translationSampleRate : 0;
  const highest = Math.max(safeOrig, safeTrans, 1);
  return Math.min(MAX_OFFLINE_MIX_SAMPLE_RATE, Math.round(highest));
}

export function mixToPcm(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings,
  targetSampleRate?: number
): MixedPcmResult {
  const targetRate = resolveOfflineMixSampleRate(
    originalSampleRate,
    translationSampleRate,
    targetSampleRate
  );

  const origTrack =
    !Number.isFinite(originalSampleRate) ||
    originalSampleRate === targetRate ||
    originalSampleRate <= 0 ||
    targetRate <= 0
      ? original
      : resampleAudio(original, originalSampleRate, targetRate);
  const transTrack =
    !Number.isFinite(translationSampleRate) ||
    translationSampleRate === targetRate ||
    translationSampleRate <= 0 ||
    targetRate <= 0
      ? translation
      : resampleAudio(translation, translationSampleRate, targetRate);

  const origNormGain = settings.normalize ? computeNormalizeGain(origTrack) : 1;
  const transNormGain = settings.normalize ? computeNormalizeGain(transTrack) : 1;

  const safeSyncOffsetMs = Number.isFinite(settings.syncOffsetMs) ? settings.syncOffsetMs : 0;
  const offsetSamples = Math.round((safeSyncOffsetMs / 1000) * targetRate);
  const translationEnd = Math.max(0, transTrack.length + offsetSamples);
  const totalLength = Math.max(origTrack.length, translationEnd);

  const origGain = settings.originalGain * origNormGain;
  const transGain = settings.translationGain * transNormGain;

  let peakLevel = 0;

  if (settings.stereoSplit) {
    const left = new Float32Array(totalLength);
    const right = new Float32Array(totalLength);
    const origPan = computeEqualPowerPanGains(STEREO_SPLIT_ORIGINAL_PAN);
    const transPan = computeEqualPowerPanGains(STEREO_SPLIT_TRANSLATION_PAN);

    for (let i = 0; i < totalLength; i++) {
      const rawO = i < origTrack.length ? origTrack[i] : 0;
      const o = Number.isFinite(rawO) ? rawO * origGain : 0;
      const tIdx = i - offsetSamples;
      const rawT = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] : 0;
      const t = Number.isFinite(rawT) ? rawT * transGain : 0;

      const l = softLimit(o * origPan.left + t * transPan.left);
      const r = softLimit(o * origPan.right + t * transPan.right);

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

    return {
      sampleRate: targetRate,
      channels: 2,
      left,
      right,
      frameCount: totalLength,
      durationSec: totalLength / targetRate,
      peakLevel,
    };
  }

  const mono = new Float32Array(totalLength);
  for (let i = 0; i < totalLength; i++) {
    const rawO = i < origTrack.length ? origTrack[i] : 0;
    const o = Number.isFinite(rawO) ? rawO * origGain : 0;
    const tIdx = i - offsetSamples;
    const rawT = tIdx >= 0 && tIdx < transTrack.length ? transTrack[tIdx] : 0;
    const t = Number.isFinite(rawT) ? rawT * transGain : 0;

    const mixed = softLimit(o + t);
    mono[i] = mixed;

    const absM = Math.abs(mixed);
    if (absM > peakLevel) {
      peakLevel = absM;
    }
  }

  return {
    sampleRate: targetRate,
    channels: 1,
    mono,
    frameCount: totalLength,
    durationSec: totalLength / targetRate,
    peakLevel,
  };
}

export function mixTracksOffline(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings
): MixRenderResult {
  const mixed = mixToPcm(
    original,
    originalSampleRate,
    translation,
    translationSampleRate,
    settings
  );

  const wavBytes =
    mixed.channels === 2 && mixed.left && mixed.right
      ? encodeStereoWav(mixed.left, mixed.right, mixed.sampleRate)
      : encodeMonoWav(mixed.mono ?? new Float32Array(0), mixed.sampleRate);

  const wavBase64 = uint8ToBase64(wavBytes);

  return {
    wavBytes,
    wavBase64,
    durationSec: mixed.durationSec,
    peakLevel: mixed.peakLevel,
  };
}

function runMixWorker(
  request: Extract<MixWorkerRequest, { kind: "mix-wav" }>,
  transfer: Transferable[],
  options?: AudioWorkerOptions
): Promise<MixWorkerResponse> {
  return new Promise((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL("./mixWorker.ts", import.meta.url), {
        type: "module",
      });
    } catch (err) {
      reject(createWorkerBootstrapError(err));
      return;
    }

    const timeoutMs =
      typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_MIX_WORKER_TIMEOUT_MS;

    let settled = false;
    let receivedMessage = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (options?.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };

    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(createAbortError());
    };

    if (options?.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(createTimeoutError());
    }, timeoutMs);

    worker.onmessage = (event: MessageEvent<MixWorkerResponse>) => {
      receivedMessage = true;
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(event.data);
    };

    worker.onerror = (event: ErrorEvent) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (!receivedMessage) {
        reject(
          createWorkerBootstrapError(
            event.error ?? new Error(event.message || getCatalog().audio.mixEngineError)
          )
        );
        return;
      }
      reject(new Error(event.message || getCatalog().audio.mixEngineError));
    };

    worker.onmessageerror = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(getCatalog().audio.mixResponseUnreadable));
    };

    try {
      worker.postMessage(request, transfer);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(getCatalog().audio.mixRequestFailed));
      }
    }
  });
}

export async function mixAndEncodeWavAsync(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings,
  options?: AudioWorkerOptions
): Promise<MixRenderResult> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  if (typeof Worker === "undefined") {
    return mixTracksOffline(
      original,
      originalSampleRate,
      translation,
      translationSampleRate,
      settings
    );
  }

  let response: MixWorkerResponse;
  try {
    const clonedOrig = new Float32Array(original);
    const clonedTrans = new Float32Array(translation);
    response = await runMixWorker(
      {
        id: nextMixWorkerRequestId++,
        kind: "mix-wav",
        original: clonedOrig,
        originalSampleRate,
        translation: clonedTrans,
        translationSampleRate,
        settings,
      },
      [clonedOrig.buffer, clonedTrans.buffer],
      options
    );
  } catch (err) {
    if (err instanceof Error && err.name === "WorkerBootstrapError") {
      return mixTracksOffline(
        original,
        originalSampleRate,
        translation,
        translationSampleRate,
        settings
      );
    }
    throw err;
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mix-wav") {
    throw new Error(getCatalog().audio.mixUnexpectedResponse);
  }

  return {
    wavBytes: response.wavBytes,
    wavBase64: response.wavBase64,
    durationSec: response.durationSec,
    peakLevel: response.peakLevel,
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
      const s = samples[idx];
      peak = Number.isFinite(s) ? Math.abs(s) : 0;
    } else {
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
