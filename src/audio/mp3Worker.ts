import type { MixSettings } from "../types/app";
import { encodeMixToMp3, encodeMonoMp3WithBase64 } from "./mp3Codec";

export type Mp3WorkerRequest =
  | {
      id: number;
      kind: "mix";
      original: Float32Array;
      originalSampleRate: number;
      translation: Float32Array;
      translationSampleRate: number;
      settings: MixSettings;
      kbps?: number;
    }
  | {
      id: number;
      kind: "mono";
      samples: Float32Array;
      sampleRate: number;
      kbps?: number;
    };

export type Mp3WorkerResponse =
  | {
      id: number;
      ok: true;
      kind: "mix";
      mp3Bytes: Uint8Array;
      mp3Base64: string;
      durationSec: number;
    }
  | {
      id: number;
      ok: true;
      kind: "mono";
      mp3Bytes: Uint8Array;
      mp3Base64: string;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

export interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<Mp3WorkerRequest>) => void) | null;
  postMessage: (message: Mp3WorkerResponse, transfer?: Transferable[]) => void;
}

export function handleMp3WorkerMessage(
  event: Pick<MessageEvent<Mp3WorkerRequest>, "data">,
  scope: Pick<WorkerGlobalScopeLike, "postMessage">
): void {
  const req = event.data;
  try {
    if (!req || typeof req !== "object") {
      throw new Error("Geçersiz MP3 kodlama isteği.");
    }
    if (req.kind === "mix") {
      const result = encodeMixToMp3(
        req.original,
        req.originalSampleRate,
        req.translation,
        req.translationSampleRate,
        req.settings,
        req.kbps
      );
      const response: Mp3WorkerResponse = {
        id: req.id,
        ok: true,
        kind: "mix",
        mp3Bytes: result.mp3Bytes,
        mp3Base64: result.mp3Base64,
        durationSec: result.durationSec,
      };
      scope.postMessage(response, [result.mp3Bytes.buffer]);
    } else if (req.kind === "mono") {
      const result = encodeMonoMp3WithBase64(req.samples, req.sampleRate, req.kbps);
      const response: Mp3WorkerResponse = {
        id: req.id,
        ok: true,
        kind: "mono",
        mp3Bytes: result.mp3Bytes,
        mp3Base64: result.mp3Base64,
      };
      scope.postMessage(response, [result.mp3Bytes.buffer]);
    } else {
      throw new Error("Bilinmeyen MP3 kodlama isteği türü.");
    }
  } catch (err) {
    const reqId =
      req && typeof req === "object" && typeof (req as { id?: unknown }).id === "number"
        ? (req as { id: number }).id
        : -1;
    const response: Mp3WorkerResponse = {
      id: reqId,
      ok: false,
      error: err instanceof Error ? err.message : "MP3 kodlama hatası.",
    };
    scope.postMessage(response);
  }
}

export function attachMp3Worker(scope: WorkerGlobalScopeLike): void {
  scope.onmessage = (event: MessageEvent<Mp3WorkerRequest>) => {
    handleMp3WorkerMessage(event, scope);
  };
}

if (
  typeof self !== "undefined" &&
  typeof window === "undefined" &&
  typeof (self as unknown as Partial<WorkerGlobalScopeLike>).postMessage === "function"
) {
  attachMp3Worker(self as unknown as WorkerGlobalScopeLike);
}
