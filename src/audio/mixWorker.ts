import type { MixSettings } from "../types/app";
import { mixTracksOffline } from "./mixer";
import { encodeMonoWav, uint8ToBase64 } from "./wavEncoder";

export type MixWorkerRequest =
  | {
      id: number;
      kind: "mix-wav";
      original: Float32Array;
      originalSampleRate: number;
      translation: Float32Array;
      translationSampleRate: number;
      settings: MixSettings;
    }
  | {
      id: number;
      kind: "mono-wav";
      samples: Float32Array;
      sampleRate: number;
    };

export type MixWorkerResponse =
  | {
      id: number;
      ok: true;
      kind: "mix-wav";
      wavBytes: Uint8Array;
      wavBase64: string;
      durationSec: number;
      peakLevel: number;
    }
  | {
      id: number;
      ok: true;
      kind: "mono-wav";
      wavBytes: Uint8Array;
      wavBase64: string;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

export interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<MixWorkerRequest>) => void) | null;
  postMessage: (message: MixWorkerResponse, transfer?: Transferable[]) => void;
}

export function handleMixWorkerMessage(
  event: Pick<MessageEvent<MixWorkerRequest>, "data">,
  scope: Pick<WorkerGlobalScopeLike, "postMessage">
): void {
  const req = event.data;
  try {
    if (!req || typeof req !== "object") {
      throw new Error("Geçersiz WAV kodlama isteği.");
    }
    if (req.kind === "mix-wav") {
      const result = mixTracksOffline(
        req.original,
        req.originalSampleRate,
        req.translation,
        req.translationSampleRate,
        req.settings
      );
      const response: MixWorkerResponse = {
        id: req.id,
        ok: true,
        kind: "mix-wav",
        wavBytes: result.wavBytes,
        wavBase64: result.wavBase64,
        durationSec: result.durationSec,
        peakLevel: result.peakLevel,
      };
      scope.postMessage(response, [result.wavBytes.buffer]);
    } else if (req.kind === "mono-wav") {
      const wavBytes = encodeMonoWav(req.samples, req.sampleRate);
      const wavBase64 = uint8ToBase64(wavBytes);
      const response: MixWorkerResponse = {
        id: req.id,
        ok: true,
        kind: "mono-wav",
        wavBytes,
        wavBase64,
      };
      scope.postMessage(response, [wavBytes.buffer]);
    } else {
      throw new Error("Bilinmeyen WAV kodlama isteği türü.");
    }
  } catch (err) {
    const reqId =
      req && typeof req === "object" && typeof (req as { id?: unknown }).id === "number"
        ? (req as { id: number }).id
        : -1;
    const response: MixWorkerResponse = {
      id: reqId,
      ok: false,
      error: err instanceof Error ? err.message : "WAV kodlama hatası.",
    };
    scope.postMessage(response);
  }
}

export function attachMixWorker(scope: WorkerGlobalScopeLike): void {
  scope.onmessage = (event: MessageEvent<MixWorkerRequest>) => {
    handleMixWorkerMessage(event, scope);
  };
}

if (
  typeof self !== "undefined" &&
  typeof window === "undefined" &&
  typeof (self as unknown as Partial<WorkerGlobalScopeLike>).postMessage === "function"
) {
  attachMixWorker(self as unknown as WorkerGlobalScopeLike);
}
