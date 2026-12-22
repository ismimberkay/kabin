import { getCatalog, interpolate } from "../i18n/runtime";
import type { MixWorkerRequest, MixWorkerResponse } from "./mixWorker";
import { MAX_SESSION_AUDIO_BYTES } from "./recorder";
import type { AudioWorkerOptions, MonoWavRenderResult } from "./types";

const BASE64_CHUNK_BYTES = 32766;
const DEFAULT_WAV_WORKER_TIMEOUT_MS = 120000;
let nextWavWorkerRequestId = 1;

export function assertWavWithinSessionLimit(
  wavBytes: Uint8Array,
  maxBytes = MAX_SESSION_AUDIO_BYTES
): void {
  if (wavBytes.byteLength > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    const actualMb = (wavBytes.byteLength / (1024 * 1024)).toFixed(1);
    throw new Error(
      interpolate(getCatalog().audio.wavExceedsSessionLimit, {
        maxMb,
        actualMb,
      })
    );
  }
}

function createAbortError(): Error {
  const err = new Error(getCatalog().audio.wavAborted);
  err.name = "AbortError";
  return err;
}

function createTimeoutError(): Error {
  const err = new Error(getCatalog().audio.wavTimeout);
  err.name = "TimeoutError";
  return err;
}

function createWorkerBootstrapError(cause: unknown): Error {
  const message =
    cause instanceof Error ? cause.message : getCatalog().audio.wavEngineInitFailed;
  const err = new Error(message);
  err.name = "WorkerBootstrapError";
  return err;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function floatToInt16(sample: number): number {
  const finite = Number.isFinite(sample) ? sample : 0;
  const clamped = Math.max(-1, Math.min(1, finite));
  const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function writeWavHeader(
  view: DataView,
  sampleRate: number,
  numChannels: number,
  dataByteLength: number
): void {
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);
}

export function encodeMonoWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeWavHeader(view, sampleRate, 1, dataByteLength);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(offset, floatToInt16(samples[i]), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const frameCount = Math.max(left.length, right.length);
  const dataByteLength = frameCount * 4;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeWavHeader(view, sampleRate, 2, dataByteLength);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    const l = i < left.length ? left[i] : 0;
    const r = i < right.length ? right[i] : 0;
    view.setInt16(offset, floatToInt16(l), true);
    view.setInt16(offset + 2, floatToInt16(r), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }

  const encodedParts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length);
    const slice = bytes.subarray(offset, end);
    const binary = String.fromCharCode.apply(null, slice as unknown as number[]);
    encodedParts.push(btoa(binary));
  }

  return encodedParts.join("");
}

export function base64ToUint8(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }

  const remainder = cleaned.length % 4;
  const padded = remainder === 0 ? cleaned : cleaned + "=".repeat(4 - remainder);
  const paddingBytes = padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0;
  const totalBytes = (padded.length / 4) * 3 - paddingBytes;
  const output = new Uint8Array(totalBytes);

  const chunkChars = 32768;
  let writeOffset = 0;

  for (let i = 0; i < padded.length; i += chunkChars) {
    const slice = padded.slice(i, Math.min(i + chunkChars, padded.length));
    const binary = atob(slice);
    for (let j = 0; j < binary.length; j++) {
      output[writeOffset++] = binary.charCodeAt(j);
    }
  }

  return output;
}

function runMonoWavWorker(
  request: Extract<MixWorkerRequest, { kind: "mono-wav" }>,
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
        : DEFAULT_WAV_WORKER_TIMEOUT_MS;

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
            event.error ?? new Error(event.message || getCatalog().audio.wavEngineError)
          )
        );
        return;
      }
      reject(new Error(event.message || getCatalog().audio.wavEngineError));
    };

    worker.onmessageerror = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(getCatalog().audio.wavResponseUnreadable));
    };

    try {
      worker.postMessage(request, transfer);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(getCatalog().audio.wavRequestFailed));
      }
    }
  });
}

export async function encodeMonoWavAsync(
  samples: Float32Array,
  sampleRate: number,
  options?: AudioWorkerOptions
): Promise<MonoWavRenderResult> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const runSync = (): MonoWavRenderResult => {
    const wavBytes = encodeMonoWav(samples, sampleRate);
    return {
      wavBytes,
    };
  };

  if (typeof Worker === "undefined") {
    return runSync();
  }

  let response: MixWorkerResponse;
  try {
    const clonedSamples = new Float32Array(samples);
    response = await runMonoWavWorker(
      {
        id: nextWavWorkerRequestId++,
        kind: "mono-wav",
        samples: clonedSamples,
        sampleRate,
      },
      [clonedSamples.buffer],
      options
    );
  } catch (err) {
    if (err instanceof Error && err.name === "WorkerBootstrapError") {
      return runSync();
    }
    throw err;
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mono-wav") {
    throw new Error(getCatalog().audio.wavUnexpectedResponse);
  }

  return {
    wavBytes: response.wavBytes,
  };
}
