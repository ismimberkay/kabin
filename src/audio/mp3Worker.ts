import type { MixSettings } from "../types/app";
import { encodeMixToMp3, encodeMonoMp3 } from "./mp3Encoder";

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
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<Mp3WorkerRequest>) => void) | null;
  postMessage: (message: Mp3WorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalScopeLike;

workerScope.onmessage = (event: MessageEvent<Mp3WorkerRequest>) => {
  const req = event.data;
  try {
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
      workerScope.postMessage(response, [result.mp3Bytes.buffer]);
    } else {
      const mp3Bytes = encodeMonoMp3(req.samples, req.sampleRate, req.kbps);
      const response: Mp3WorkerResponse = {
        id: req.id,
        ok: true,
        kind: "mono",
        mp3Bytes,
      };
      workerScope.postMessage(response, [mp3Bytes.buffer]);
    }
  } catch (err) {
    const response: Mp3WorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : "MP3 kodlama hatası.",
    };
    workerScope.postMessage(response);
  }
};
