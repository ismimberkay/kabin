import { getCatalog } from "../i18n/runtime";
import type { MixSettings } from "../types/app";
import type { MixMp3RenderResult, MonoMp3RenderResult } from "./mp3Codec";
import type { Mp3WorkerRequest, Mp3WorkerResponse } from "./mp3Worker";
import type { AudioWorkerOptions } from "./types";

export type { MixMp3RenderResult, MonoMp3RenderResult } from "./mp3Codec";

let nextWorkerRequestId = 1;

const DEFAULT_KBPS = 128;
const DEFAULT_MP3_WORKER_TIMEOUT_MS = 120000;

function createAbortError(): Error {
  const err = new Error(getCatalog().audio.mp3Aborted);
  err.name = "AbortError";
  return err;
}

function createTimeoutError(): Error {
  const err = new Error(getCatalog().audio.mp3Timeout);
  err.name = "TimeoutError";
  return err;
}

function createWorkerBootstrapError(cause: unknown): Error {
  const message =
    cause instanceof Error ? cause.message : getCatalog().audio.mp3EngineInitFailed;
  const err = new Error(message);
  err.name = "WorkerBootstrapError";
  return err;
}

function runMp3Worker(
  request: Mp3WorkerRequest,
  transfer: Transferable[],
  options?: AudioWorkerOptions
): Promise<Mp3WorkerResponse> {
  return new Promise((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL("./mp3Worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (err) {
      reject(createWorkerBootstrapError(err));
      return;
    }

    const timeoutMs =
      typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_MP3_WORKER_TIMEOUT_MS;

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

    worker.onmessage = (event: MessageEvent<Mp3WorkerResponse>) => {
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
            event.error ?? new Error(event.message || getCatalog().audio.mp3EngineError)
          )
        );
        return;
      }
      reject(new Error(event.message || getCatalog().audio.mp3EngineError));
    };

    worker.onmessageerror = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(getCatalog().audio.mp3ResponseUnreadable));
    };

    try {
      worker.postMessage(request, transfer);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(getCatalog().audio.mp3RequestFailed));
      }
    }
  });
}

export async function encodeMixToMp3Async(
  original: Float32Array,
  originalSampleRate: number,
  translation: Float32Array,
  translationSampleRate: number,
  settings: MixSettings,
  kbps = DEFAULT_KBPS,
  options?: AudioWorkerOptions
): Promise<MixMp3RenderResult> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const runFallback = async (): Promise<MixMp3RenderResult> => {
    const codec = await import("./mp3Codec");
    return codec.encodeMixToMp3(
      original,
      originalSampleRate,
      translation,
      translationSampleRate,
      settings,
      kbps
    );
  };

  if (typeof Worker === "undefined") {
    return runFallback();
  }

  let response: Mp3WorkerResponse;
  try {
    const clonedOrig = new Float32Array(original);
    const clonedTrans = new Float32Array(translation);
    response = await runMp3Worker(
      {
        id: nextWorkerRequestId++,
        kind: "mix",
        original: clonedOrig,
        originalSampleRate,
        translation: clonedTrans,
        translationSampleRate,
        settings,
        kbps,
      },
      [clonedOrig.buffer, clonedTrans.buffer],
      options
    );
  } catch (err) {
    if (err instanceof Error && err.name === "WorkerBootstrapError") {
      return runFallback();
    }
    throw err;
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mix") {
    throw new Error(getCatalog().audio.mp3UnexpectedResponse);
  }

  return {
    mp3Bytes: response.mp3Bytes,
    mp3Base64: response.mp3Base64,
    durationSec: response.durationSec,
  };
}

export async function encodeMonoMp3Base64Async(
  samples: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS,
  options?: AudioWorkerOptions
): Promise<MonoMp3RenderResult> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const runFallback = async (): Promise<MonoMp3RenderResult> => {
    const codec = await import("./mp3Codec");
    return codec.encodeMonoMp3WithBase64(samples, sampleRate, kbps);
  };

  if (typeof Worker === "undefined") {
    return runFallback();
  }

  let response: Mp3WorkerResponse;
  try {
    const clonedSamples = new Float32Array(samples);
    response = await runMp3Worker(
      {
        id: nextWorkerRequestId++,
        kind: "mono",
        samples: clonedSamples,
        sampleRate,
        kbps,
      },
      [clonedSamples.buffer],
      options
    );
  } catch (err) {
    if (err instanceof Error && err.name === "WorkerBootstrapError") {
      return runFallback();
    }
    throw err;
  }

  if (!response.ok) {
    throw new Error(response.error);
  }

  if (response.kind !== "mono") {
    throw new Error(getCatalog().audio.mp3UnexpectedResponse);
  }

  return {
    mp3Bytes: response.mp3Bytes,
    mp3Base64: response.mp3Base64,
  };
}

export async function encodeMonoMp3Async(
  samples: Float32Array,
  sampleRate: number,
  kbps = DEFAULT_KBPS,
  options?: AudioWorkerOptions
): Promise<Uint8Array> {
  const result = await encodeMonoMp3Base64Async(samples, sampleRate, kbps, options);
  return result.mp3Bytes;
}
