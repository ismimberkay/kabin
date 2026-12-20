import { describe, expect, it, vi } from "vitest";
import type { MixSettings } from "../../types/app";
import { mixTracksOffline } from "../mixer";
import {
  encodeMixToMp3,
  encodeMonoMp3,
  encodeMonoMp3WithBase64,
  encodeStereoMp3,
  resolveBitrate,
  resolveSupportedSampleRate,
} from "../mp3Codec";
import {
  attachMp3Worker,
  handleMp3WorkerMessage,
  type Mp3WorkerRequest,
  type Mp3WorkerResponse,
  type WorkerGlobalScopeLike,
} from "../mp3Worker";
import {
  encodeMixToMp3Async,
  encodeMonoMp3Async,
  encodeMonoMp3Base64Async,
} from "../mp3Encoder";
import { base64ToUint8 } from "../wavEncoder";

function createSineWave(
  frequencyHz: number,
  sampleRate: number,
  durationSec: number,
  amplitude = 0.45
): Float32Array {
  const length = Math.round(sampleRate * durationSec);
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    samples[i] = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude;
  }
  return samples;
}

function hasValidMp3Header(bytes: Uint8Array): boolean {
  if (bytes.length < 3) {
    return false;
  }
  const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  if (hasId3) {
    return true;
  }
  for (let i = 0; i < Math.min(bytes.length - 1, 64); i++) {
    if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0) {
      return true;
    }
  }
  return false;
}

describe("mp3Encoder", () => {
  it("encodes mono Float32Array samples into valid MP3 frames", () => {
    const samples = createSineWave(440, 44100, 1.0);
    samples[0] = 2.5;
    samples[1] = -2.5;
    samples[2] = Number.NaN;

    const mp3 = encodeMonoMp3(samples, 44100);

    expect(mp3.length).toBeGreaterThan(1000);
    expect(hasValidMp3Header(mp3)).toBe(true);
    expect(mp3[0]).toBe(0xff);
    expect(mp3[1] === 0xfb || mp3[1] === 0xf3 || mp3[1] === 0xfa || mp3[1] === 0xf2).toBe(true);
  });

  it("encodes 24 kHz mono samples (Gemini TTS rate) into valid MPEG-2 MP3 frames", () => {
    const samples = createSineWave(330, 24000, 1.0);
    const mp3 = encodeMonoMp3(samples, 24000, 128);

    expect(mp3.length).toBeGreaterThan(1000);
    expect(hasValidMp3Header(mp3)).toBe(true);
  });

  it("encodes stereo Float32Array channels with unequal lengths into valid MP3 frames", () => {
    const left = createSineWave(440, 48000, 1.0);
    const right = createSineWave(660, 48000, 0.75);

    const mp3 = encodeStereoMp3(left, right, 48000, 128);

    expect(mp3.length).toBeGreaterThan(1000);
    expect(hasValidMp3Header(mp3)).toBe(true);
  });

  it("encodeMixToMp3 produces valid mono and stereo-split MP3 significantly smaller than WAV", () => {
    const original = createSineWave(300, 24000, 2.0, 0.4);
    const translation = createSineWave(520, 48000, 2.0, 0.4);

    const monoSettings: MixSettings = {
      originalGain: 0.3,
      translationGain: 0.9,
      syncOffsetMs: 120,
      normalize: true,
      stereoSplit: false,
    };

    const wavMono = mixTracksOffline(original, 24000, translation, 48000, monoSettings);
    const mp3Mono = encodeMixToMp3(original, 24000, translation, 48000, monoSettings);

    expect(mp3Mono.mp3Bytes.length).toBeGreaterThan(1000);
    expect(hasValidMp3Header(mp3Mono.mp3Bytes)).toBe(true);
    expect(mp3Mono.durationSec).toBeCloseTo(wavMono.durationSec, 5);
    expect(mp3Mono.mp3Bytes.length).toBeLessThan(wavMono.wavBytes.length / 4);
    expect(base64ToUint8(mp3Mono.mp3Base64)).toEqual(mp3Mono.mp3Bytes);

    const stereoSettings: MixSettings = {
      ...monoSettings,
      stereoSplit: true,
    };

    const wavStereo = mixTracksOffline(original, 24000, translation, 48000, stereoSettings);
    const mp3Stereo = encodeMixToMp3(original, 24000, translation, 48000, stereoSettings);

    expect(mp3Stereo.mp3Bytes.length).toBeGreaterThan(1000);
    expect(hasValidMp3Header(mp3Stereo.mp3Bytes)).toBe(true);
    expect(mp3Stereo.durationSec).toBeCloseTo(wavStereo.durationSec, 5);
    expect(mp3Stereo.mp3Bytes.length).toBeLessThan(wavStereo.wavBytes.length / 6);
  });

  it("resolveSupportedSampleRate caps >48 kHz rates to 48 kHz and resolves nearest supported rates", () => {
    expect(resolveSupportedSampleRate(96000)).toBe(48000);
    expect(resolveSupportedSampleRate(192000)).toBe(48000);
    expect(resolveSupportedSampleRate(48000)).toBe(48000);
    expect(resolveSupportedSampleRate(44100)).toBe(44100);
    expect(resolveSupportedSampleRate(24000)).toBe(24000);
    expect(resolveSupportedSampleRate(30000)).toBe(32000);
    expect(resolveSupportedSampleRate(0)).toBe(44100);
    expect(resolveSupportedSampleRate(Number.NaN)).toBe(44100);
  });

  it("resolveBitrate clamps requested kbps to MPEG-1/2 valid bounds per sample rate", () => {
    expect(resolveBitrate(8000, 320)).toBe(64);
    expect(resolveBitrate(12000, 4)).toBe(8);
    expect(resolveBitrate(24000, 320)).toBe(160);
    expect(resolveBitrate(24000, 8)).toBe(16);
    expect(resolveBitrate(48000, 512)).toBe(320);
    expect(resolveBitrate(48000, 12)).toBe(32);
    expect(resolveBitrate(48000, Number.NaN)).toBe(128);
  });

  it("encodes 96 kHz input by downsampling cleanly to 48 kHz without blowing up duration", () => {
    const highRate = createSineWave(440, 96000, 0.5, 0.4);
    const mp3 = encodeMonoMp3(highRate, 96000, 128);
    expect(mp3.length).toBeGreaterThan(500);
    expect(hasValidMp3Header(mp3)).toBe(true);

    const mixRes = encodeMixToMp3(
      highRate,
      96000,
      createSineWave(660, 96000, 0.5, 0.4),
      96000,
      {
        originalGain: 0.5,
        translationGain: 0.8,
        syncOffsetMs: 0,
        normalize: false,
        stereoSplit: true,
      },
      128
    );
    expect(mixRes.durationSec).toBeCloseTo(0.5, 2);
    expect(hasValidMp3Header(mixRes.mp3Bytes)).toBe(true);
  });

  it("async MP3 encoders keep caller buffers intact and reject immediately when signal is aborted", async () => {
    const original = createSineWave(300, 24000, 0.25, 0.4);
    const translation = createSineWave(500, 24000, 0.25, 0.4);
    const res = await encodeMixToMp3Async(original, 24000, translation, 24000, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    });
    expect(original.length).toBe(6000);
    expect(translation.length).toBe(6000);
    expect(hasValidMp3Header(res.mp3Bytes)).toBe(true);

    const monoBytes = await encodeMonoMp3Async(original, 24000, 128);
    expect(original.length).toBe(6000);
    expect(hasValidMp3Header(monoBytes)).toBe(true);

    const controller = new AbortController();
    controller.abort();
    await expect(
      encodeMixToMp3Async(
        original,
        24000,
        translation,
        24000,
        {
          originalGain: 0.5,
          translationGain: 0.8,
          syncOffsetMs: 0,
          normalize: false,
          stereoSplit: false,
        },
        128,
        { signal: controller.signal }
      )
    ).rejects.toThrow();

    const monoBase64Res = await encodeMonoMp3Base64Async(original, 24000, 128);
    expect(hasValidMp3Header(monoBase64Res.mp3Bytes)).toBe(true);
    expect(base64ToUint8(monoBase64Res.mp3Base64)).toEqual(monoBase64Res.mp3Bytes);
  });

  it("MP3 worker timeouts reject with TimeoutError without falling back to main-thread sync encoding", async () => {
    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class HangingMp3Worker {
      public onmessage: ((ev: MessageEvent<unknown>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public postMessage = vi.fn();
      public terminate = terminateSpy;
    }

    Object.defineProperty(globalThis, "Worker", {
      value: HangingMp3Worker,
      configurable: true,
    });

    try {
      const samples = createSineWave(440, 24000, 0.1, 0.4);
      const settings: MixSettings = {
        originalGain: 0.5,
        translationGain: 0.8,
        syncOffsetMs: 0,
        normalize: false,
        stereoSplit: false,
      };

      await expect(
        encodeMixToMp3Async(samples, 24000, samples, 24000, settings, 128, { timeoutMs: 15 })
      ).rejects.toMatchObject({ name: "TimeoutError" });

      await expect(
        encodeMonoMp3Base64Async(samples, 24000, 128, { timeoutMs: 15 })
      ).rejects.toMatchObject({ name: "TimeoutError" });

      expect(terminateSpy).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("encodeMonoMp3 and encodeStereoMp3 handle non-finite sampleRate safely without NaN resample errors", () => {
    const mono = createSineWave(440, 44100, 0.25, 0.4);
    const referenceMono = encodeMonoMp3(mono, 44100, 128);
    const monoOut = encodeMonoMp3(mono, Number.NaN, 128);
    expect(monoOut.length).toBe(referenceMono.length);
    expect(hasValidMp3Header(monoOut)).toBe(true);

    const referenceStereo = encodeStereoMp3(mono, mono, 44100, 128);
    const stereoOut = encodeStereoMp3(mono, mono, Number.POSITIVE_INFINITY, 128);
    expect(stereoOut.length).toBe(referenceStereo.length);
    expect(hasValidMp3Header(stereoOut)).toBe(true);
  });

  it("async MP3 worker falls back to main-thread codec when worker.onerror fires before any message", async () => {
    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class AsyncBootstrapErrorWorker {
      public onmessage: ((ev: MessageEvent<Mp3WorkerResponse>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public postMessage = vi.fn(() => {
        queueMicrotask(() => {
          this.onerror?.({ message: "Failed to load module worker" } as ErrorEvent);
        });
      });
      public terminate = terminateSpy;
    }

    Object.defineProperty(globalThis, "Worker", {
      value: AsyncBootstrapErrorWorker,
      configurable: true,
    });

    try {
      const samples = createSineWave(440, 24000, 0.15, 0.4);
      const settings: MixSettings = {
        originalGain: 0.5,
        translationGain: 0.8,
        syncOffsetMs: 0,
        normalize: false,
        stereoSplit: false,
      };

      const mixRes = await encodeMixToMp3Async(samples, 24000, samples, 24000, settings, 128);
      expect(hasValidMp3Header(mixRes.mp3Bytes)).toBe(true);
      expect(base64ToUint8(mixRes.mp3Base64)).toEqual(mixRes.mp3Bytes);

      const monoRes = await encodeMonoMp3Base64Async(samples, 24000, 128);
      expect(hasValidMp3Header(monoRes.mp3Bytes)).toBe(true);
      expect(base64ToUint8(monoRes.mp3Base64)).toEqual(monoRes.mp3Bytes);
      expect(terminateSpy).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("async MP3 worker protocol delegates to real mp3Worker.ts and transfers detached ArrayBuffers in both directions", async () => {
    const originalWorker = globalThis.Worker;
    let transferredRequestCount = 0;
    let transferredReplyCount = 0;

    class ProtocolMp3Worker {
      public onmessage: ((ev: MessageEvent<Mp3WorkerResponse>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public terminate = vi.fn();
      private readonly innerScope: WorkerGlobalScopeLike;

      constructor() {
        this.innerScope = {
          onmessage: null,
          postMessage: (resp: Mp3WorkerResponse, replyTransfer: Transferable[] = []) => {
            const clonedResp = structuredClone(resp, { transfer: replyTransfer });
            for (const buf of replyTransfer) {
              if (buf instanceof ArrayBuffer && buf.byteLength === 0) {
                transferredReplyCount += 1;
              }
            }
            this.onmessage?.({ data: clonedResp } as MessageEvent<Mp3WorkerResponse>);
          },
        };
        attachMp3Worker(this.innerScope);
      }

      public postMessage = vi.fn((req: Mp3WorkerRequest, transfer: Transferable[] = []) => {
        const cloned = structuredClone(req, { transfer });
        for (const buf of transfer) {
          if (buf instanceof ArrayBuffer && buf.byteLength === 0) {
            transferredRequestCount += 1;
          }
        }
        queueMicrotask(() => {
          this.innerScope.onmessage?.({ data: cloned } as MessageEvent<Mp3WorkerRequest>);
        });
      });
    }

    Object.defineProperty(globalThis, "Worker", {
      value: ProtocolMp3Worker,
      configurable: true,
    });

    try {
      const original = createSineWave(300, 24000, 0.2, 0.4);
      const translation = createSineWave(500, 24000, 0.2, 0.4);
      const origSample0 = original[10];
      const transSample0 = translation[10];

      const mixRes = await encodeMixToMp3Async(original, 24000, translation, 24000, {
        originalGain: 0.4,
        translationGain: 0.8,
        syncOffsetMs: 0,
        normalize: false,
        stereoSplit: false,
      });
      expect(original.buffer.byteLength).toBe(original.length * 4);
      expect(translation.buffer.byteLength).toBe(translation.length * 4);
      expect(original[10]).toBe(origSample0);
      expect(translation[10]).toBe(transSample0);
      expect(hasValidMp3Header(mixRes.mp3Bytes)).toBe(true);
      expect(base64ToUint8(mixRes.mp3Base64)).toEqual(mixRes.mp3Bytes);

      const expectedMono = encodeMonoMp3WithBase64(original, 24000, 128);
      const monoRes = await encodeMonoMp3Base64Async(original, 24000, 128);
      expect(original.buffer.byteLength).toBe(original.length * 4);
      expect(original[10]).toBe(origSample0);
      expect(hasValidMp3Header(monoRes.mp3Bytes)).toBe(true);
      expect(monoRes.mp3Bytes).toEqual(expectedMono.mp3Bytes);
      expect(monoRes.mp3Base64).toBe(expectedMono.mp3Base64);
      expect(base64ToUint8(monoRes.mp3Base64)).toEqual(monoRes.mp3Bytes);
      expect(transferredRequestCount).toBe(3);
      expect(transferredReplyCount).toBe(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("mp3Worker returns ok: false error responses without transferables and async encoders reject without sync fallback", async () => {
    const captured: Array<{ message: Mp3WorkerResponse; transfer?: Transferable[] }> = [];
    const mockScope = {
      postMessage: vi.fn((message: Mp3WorkerResponse, transfer?: Transferable[]) => {
        captured.push({ message, transfer });
      }),
    };

    handleMp3WorkerMessage(
      {
        data: {
          id: 11,
          kind: "mix",
          original: new Float32Array([0.1, -0.1]),
          originalSampleRate: 24000,
          translation: new Float32Array([0.1, -0.1]),
          translationSampleRate: 24000,
          settings: null as unknown as MixSettings,
        },
      },
      mockScope
    );
    handleMp3WorkerMessage(
      {
        data: {
          id: 12,
          kind: "mono",
          samples: null as unknown as Float32Array,
          sampleRate: 24000,
        },
      },
      mockScope
    );
    handleMp3WorkerMessage(
      {
        data: { id: 13, kind: "unsupported" } as unknown as Mp3WorkerRequest,
      },
      mockScope
    );

    expect(captured).toHaveLength(3);
    expect(captured[0].message).toMatchObject({ id: 11, ok: false });
    expect(captured[0].transfer).toBeUndefined();
    expect(captured[1].message).toMatchObject({ id: 12, ok: false });
    expect(captured[1].transfer).toBeUndefined();
    expect(captured[2].message).toEqual({
      id: 13,
      ok: false,
      error: "Bilinmeyen MP3 kodlama isteği türü.",
    });
    expect(captured[2].transfer).toBeUndefined();

    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class RealHandlerErrorMp3Worker {
      public onmessage: ((ev: MessageEvent<Mp3WorkerResponse>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public terminate = terminateSpy;
      private readonly innerScope: WorkerGlobalScopeLike;

      constructor() {
        this.innerScope = {
          onmessage: null,
          postMessage: (resp: Mp3WorkerResponse, replyTransfer: Transferable[] = []) => {
            const clonedResp = structuredClone(resp, { transfer: replyTransfer });
            this.onmessage?.({ data: clonedResp } as MessageEvent<Mp3WorkerResponse>);
          },
        };
        attachMp3Worker(this.innerScope);
      }

      public postMessage = vi.fn((req: Mp3WorkerRequest, transfer: Transferable[] = []) => {
        const cloned = structuredClone(req, { transfer });
        queueMicrotask(() => {
          const corrupted =
            cloned.kind === "mono"
              ? ({ ...cloned, samples: null as unknown as Float32Array } as Mp3WorkerRequest)
              : cloned;
          this.innerScope.onmessage?.({ data: corrupted } as MessageEvent<Mp3WorkerRequest>);
        });
      });
    }

    Object.defineProperty(globalThis, "Worker", {
      value: RealHandlerErrorMp3Worker,
      configurable: true,
    });

    try {
      const samples = createSineWave(440, 24000, 0.1, 0.3);
      await expect(
        encodeMixToMp3Async(
          samples,
          24000,
          samples,
          24000,
          null as unknown as MixSettings
        )
      ).rejects.toThrow();

      await expect(encodeMonoMp3Base64Async(samples, 24000, 128)).rejects.toThrow();
      expect(terminateSpy).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });
});
