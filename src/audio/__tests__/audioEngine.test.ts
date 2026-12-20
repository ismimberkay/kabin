import { afterEach, describe, expect, it, vi } from "vitest";
import type { MixSettings } from "../../types/app";
import {
  computeRms,
  extractTimelineWaveformPeaks,
  extractWaveformPeaks,
  mixTracksOffline,
  normalizeRms,
  resampleLinear,
  softLimit,
} from "../mixer";
import {
  BoothPlayback,
  DualTrackPreview,
  resolvePreviewGains,
} from "../syncPlayer";
import {
  downmixInputChannels,
  extractFloat32Chunk,
  measureSignalStats,
  MicMonitor,
  PcmRecorder,
  readAppliedConstraints,
} from "../recorder";
import {
  computeActiveParagraphIndex,
  generateFallbackTitle,
  splitParagraphs,
} from "../textProgress";
import {
  base64ToUint8,
  encodeMonoWav,
  encodeStereoWav,
  uint8ToBase64,
} from "../wavEncoder";

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function readInt16Samples(wavBytes: Uint8Array): Int16Array {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const dataSize = view.getUint32(40, true);
  const count = dataSize / 2;
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getInt16(44 + i * 2, true);
  }
  return out;
}

describe("wavEncoder", () => {
  it("encodes valid mono 16-bit PCM WAV header and clamps samples", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1.8, -2.5, Number.NaN, Number.POSITIVE_INFINITY]);
    const wav = encodeMonoWav(samples, 48000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

    expect(wav.length).toBe(44 + samples.length * 2);
    expect(readAscii(wav, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(readAscii(wav, 8, 4)).toBe("WAVE");
    expect(readAscii(wav, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(96000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(wav, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(samples.length * 2);

    const pcm = readInt16Samples(wav);
    expect(pcm[0]).toBe(0);
    expect(pcm[1]).toBe(16384);
    expect(pcm[2]).toBe(-16384);
    expect(pcm[3]).toBe(32767);
    expect(pcm[4]).toBe(-32768);
    expect(pcm[5]).toBe(0);
    expect(pcm[6]).toBe(0);
  });

  it("encodes valid stereo interleaved WAV header and pads shorter channel", () => {
    const left = new Float32Array([0.5, -1.5, 0.25]);
    const right = new Float32Array([-0.5]);
    const wav = encodeStereoWav(left, right, 44100);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

    expect(wav.length).toBe(44 + 3 * 4);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint32(40, true)).toBe(12);

    const pcm = readInt16Samples(wav);
    expect(pcm[0]).toBe(16384);
    expect(pcm[1]).toBe(-16384);
    expect(pcm[2]).toBe(-32768);
    expect(pcm[3]).toBe(0);
    expect(pcm[4]).toBe(8192);
    expect(pcm[5]).toBe(0);
  });

  it("round-trips base64 accurately for empty, small, and multi-megabyte buffers", () => {
    expect(uint8ToBase64(new Uint8Array(0))).toBe("");
    expect(base64ToUint8("")).toEqual(new Uint8Array(0));

    const small = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    expect(base64ToUint8(uint8ToBase64(small))).toEqual(small);

    const largeSize = 2 * 1024 * 1024 + 13;
    const large = new Uint8Array(largeSize);
    for (let i = 0; i < largeSize; i++) {
      large[i] = (i * 31 + 7) & 0xff;
    }

    const encoded = uint8ToBase64(large);
    const decoded = base64ToUint8(encoded);
    expect(decoded.length).toBe(large.length);
    expect(decoded[0]).toBe(large[0]);
    expect(decoded[100000]).toBe(large[100000]);
    expect(decoded[largeSize - 1]).toBe(large[largeSize - 1]);
  });
});

describe("mixer DSP utilities", () => {
  it("computes RMS accurately", () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 6);

    const sine = new Float32Array(4800);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = Math.sin((2 * Math.PI * 10 * i) / sine.length);
    }
    expect(computeRms(sine)).toBeCloseTo(Math.SQRT1_2, 4);
  });

  it("normalizes RMS to target and caps gain at 6.0 for near-silence", () => {
    const quiet = new Float32Array(1000).fill(0.05);
    const normalized = normalizeRms(quiet);
    expect(computeRms(normalized)).toBeCloseTo(0.14, 5);
    expect(quiet[0]).toBeCloseTo(0.05, 6);

    const whisper = new Float32Array(1000).fill(0.001);
    const capped = normalizeRms(whisper, 0.14);
    expect(computeRms(capped)).toBeCloseTo(0.006, 6);

    const silence = new Float32Array(500);
    const normalizedSilence = normalizeRms(silence);
    expect(computeRms(normalizedSilence)).toBe(0);
  });

  it("softLimit stays transparent below 0.92 and strictly bounded under 1.0 above", () => {
    expect(softLimit(0)).toBe(0);
    expect(softLimit(0.5)).toBe(0.5);
    expect(softLimit(-0.92)).toBe(-0.92);
    expect(softLimit(0.92)).toBe(0.92);

    const compressed = softLimit(1.5);
    expect(compressed).toBeGreaterThan(0.92);
    expect(compressed).toBeLessThanOrEqual(1.0);
    expect(softLimit(-1.5)).toBeCloseTo(-compressed, 10);

    expect(softLimit(100)).toBeLessThanOrEqual(1.0);
    expect(softLimit(-100)).toBeGreaterThanOrEqual(-1.0);
    expect(softLimit(Number.NaN)).toBe(0);
  });

  it("resamples audio linearly across sample rates", () => {
    const src = new Float32Array([0, 0.5, 1.0, 0.5]);
    const upsampled = resampleLinear(src, 24000, 48000);
    expect(upsampled.length).toBe(8);
    expect(upsampled[0]).toBeCloseTo(0, 5);
    expect(upsampled[1]).toBeCloseTo(0.25, 5);
    expect(upsampled[2]).toBeCloseTo(0.5, 5);

    const same = resampleLinear(src, 48000, 48000);
    expect(same).toEqual(src);
    expect(same).not.toBe(src);
  });
});

describe("mixTracksOffline", () => {
  const baseSettings: MixSettings = {
    originalGain: 1.0,
    translationGain: 1.0,
    syncOffsetMs: 0,
    normalize: false,
    stereoSplit: false,
  };

  it("pads trailing silence on shorter original track for decalage", () => {
    const rate = 1000;
    const original = new Float32Array(1000).fill(0.2);
    const translation = new Float32Array(1500).fill(0.4);

    const result = mixTracksOffline(original, rate, translation, rate, {
      ...baseSettings,
      originalGain: 0.5,
      translationGain: 0.5,
    });

    expect(result.durationSec).toBeCloseTo(1.5, 5);
    const pcm = readInt16Samples(result.wavBytes);
    expect(pcm.length).toBe(1500);
    expect(pcm[500] / 32767).toBeCloseTo(0.3, 3);
    expect(pcm[1200] / 32767).toBeCloseTo(0.2, 3);
    expect(base64ToUint8(result.wavBase64)).toEqual(result.wavBytes);
  });

  it("handles positive and negative syncOffsetMs shifts accurately", () => {
    const rate = 1000;
    const original = new Float32Array(500);
    original[100] = 0.4;

    const translation = new Float32Array(500);
    translation[100] = 0.4;

    const delayed = mixTracksOffline(original, rate, translation, rate, {
      ...baseSettings,
      syncOffsetMs: 50,
    });
    const delayedPcm = readInt16Samples(delayed.wavBytes);
    expect(delayedPcm.length).toBe(550);
    expect(delayedPcm[100] / 32767).toBeCloseTo(0.4, 3);
    expect(delayedPcm[150] / 32767).toBeCloseTo(0.4, 3);

    const advanced = mixTracksOffline(original, rate, translation, rate, {
      ...baseSettings,
      syncOffsetMs: -40,
    });
    const advancedPcm = readInt16Samples(advanced.wavBytes);
    expect(advancedPcm.length).toBe(500);
    expect(advancedPcm[60] / 32767).toBeCloseTo(0.4, 3);
    expect(advancedPcm[100] / 32767).toBeCloseTo(0.4, 3);
  });

  it("applies stereo split panning weights and outputs 2-channel WAV", () => {
    const rate = 1000;
    const original = new Float32Array(100).fill(0.5);
    const silent = new Float32Array(100);

    const origOnly = mixTracksOffline(original, rate, silent, rate, {
      ...baseSettings,
      stereoSplit: true,
    });
    const origView = new DataView(origOnly.wavBytes.buffer);
    expect(origView.getUint16(22, true)).toBe(2);
    const origPcm = readInt16Samples(origOnly.wavBytes);
    expect(origPcm[0] / 32767).toBeCloseTo(0.5 * 0.85, 3);
    expect(origPcm[1] / 32767).toBeCloseTo(0.5 * 0.45, 3);

    const translation = new Float32Array(100).fill(0.5);
    const transOnly = mixTracksOffline(silent, rate, translation, rate, {
      ...baseSettings,
      stereoSplit: true,
    });
    const transPcm = readInt16Samples(transOnly.wavBytes);
    expect(transPcm[0] / 32767).toBeCloseTo(0.5 * 0.65, 3);
    expect(transPcm[1] / 32767).toBeCloseTo(0.5 * 0.95, 3);
  });

  it("protects hot mixes from clipping via soft limiter and resamples mismatched rates", () => {
    const original = new Float32Array(240).fill(0.9);
    const translation = new Float32Array(480).fill(0.9);

    const result = mixTracksOffline(original, 24000, translation, 48000, {
      ...baseSettings,
      originalGain: 1.5,
      translationGain: 1.5,
    });

    const view = new DataView(result.wavBytes.buffer);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(result.peakLevel).toBeGreaterThan(0.92);
    expect(result.peakLevel).toBeLessThanOrEqual(1.0);

    const pcm = readInt16Samples(result.wavBytes);
    expect(pcm.length).toBe(480);
    expect(pcm[0]).toBeGreaterThan(30000);
    expect(pcm[0]).toBeLessThanOrEqual(32767);
  });

  it("applies RMS normalization before gain scaling when enabled", () => {
    const rate = 1000;
    const quietOrig = new Float32Array(200).fill(0.05);
    const loudTrans = new Float32Array(200).fill(0.5);

    const normalized = mixTracksOffline(quietOrig, rate, loudTrans, rate, {
      ...baseSettings,
      originalGain: 1.0,
      translationGain: 0,
      normalize: true,
    });

    const pcm = readInt16Samples(normalized.wavBytes);
    expect(pcm[10] / 32767).toBeCloseTo(0.14, 3);
  });
});

describe("extractWaveformPeaks", () => {
  it("buckets peaks accurately and clamps to 0..1", () => {
    expect(extractWaveformPeaks(new Float32Array(0), 10)).toEqual(new Array(10).fill(0));
    expect(extractWaveformPeaks(new Float32Array([0.5]), 0)).toEqual([]);

    const samples = new Float32Array(100);
    samples[5] = 0.25;
    samples[52] = -0.8;
    samples[95] = 1.6;

    const peaks = extractWaveformPeaks(samples, 10);
    expect(peaks.length).toBe(10);
    expect(peaks[0]).toBeCloseTo(0.25, 5);
    expect(peaks[1]).toBe(0);
    expect(peaks[5]).toBeCloseTo(0.8, 5);
    expect(peaks[9]).toBe(1);
  });

  it("extractTimelineWaveformPeaks maps shorter tracks to exact timeline seconds without stretching", () => {
    const rate = 100;
    const totalDurationSec = 10;
    const shortTrack = new Float32Array(250);
    shortTrack[100] = 0.75;
    shortTrack[200] = 0.5;

    const peaks = extractTimelineWaveformPeaks(shortTrack, rate, totalDurationSec, 10, 0);
    expect(peaks.length).toBe(10);
    expect(peaks[0]).toBe(0);
    expect(peaks[1]).toBeCloseTo(0.75, 5);
    expect(peaks[2]).toBeCloseTo(0.5, 5);
    for (let i = 3; i < 10; i++) {
      expect(peaks[i]).toBe(0);
    }
  });

  it("extractTimelineWaveformPeaks shifts peaks accurately for positive and negative sync offsets", () => {
    const rate = 100;
    const track = new Float32Array(400);
    track[50] = 0.6;
    track[250] = 0.9;

    const delayed = extractTimelineWaveformPeaks(track, rate, 10, 10, 2);
    expect(delayed[0]).toBe(0);
    expect(delayed[1]).toBe(0);
    expect(delayed[2]).toBeCloseTo(0.6, 5);
    expect(delayed[4]).toBeCloseTo(0.9, 5);
    expect(delayed[6]).toBe(0);

    const advanced = extractTimelineWaveformPeaks(track, rate, 10, 10, -2);
    expect(advanced[0]).toBeCloseTo(0.9, 5);
    expect(advanced[1]).toBe(0);
    expect(advanced[2]).toBe(0);
  });
});

describe("textProgress", () => {
  it("splits paragraphs cleanly across blank lines, CRLF, and single newlines", () => {
    expect(splitParagraphs("   \n\n  ")).toEqual([]);
    expect(splitParagraphs("First para.\r\n\r\nSecond para.\n\n\nThird para.")).toEqual([
      "First para.",
      "Second para.",
      "Third para.",
    ]);
    expect(splitParagraphs("Line one\nLine two\nLine three")).toEqual([
      "Line one",
      "Line two",
      "Line three",
    ]);
  });

  it("maps active paragraph index proportionally to character length and clamps bounds", () => {
    const paragraphs = ["a".repeat(10), "b".repeat(70), "c".repeat(20)];

    expect(computeActiveParagraphIndex([], 0.5)).toBe(0);
    expect(computeActiveParagraphIndex(["only"], 0.9)).toBe(0);
    expect(computeActiveParagraphIndex(paragraphs, -0.5)).toBe(0);
    expect(computeActiveParagraphIndex(paragraphs, 0)).toBe(0);
    expect(computeActiveParagraphIndex(paragraphs, 0.09)).toBe(0);
    expect(computeActiveParagraphIndex(paragraphs, 0.1)).toBe(1);
    expect(computeActiveParagraphIndex(paragraphs, 0.5)).toBe(1);
    expect(computeActiveParagraphIndex(paragraphs, 0.79)).toBe(1);
    expect(computeActiveParagraphIndex(paragraphs, 0.8)).toBe(2);
    expect(computeActiveParagraphIndex(paragraphs, 1)).toBe(2);
    expect(computeActiveParagraphIndex(paragraphs, 1.5)).toBe(2);
  });

  it("generates sanitized local-date fallback titles with up to 4 words", () => {
    const fixedDate = new Date(2026, 11, 20, 14, 30, 0);

    expect(
      generateFallbackTitle("İlk üç kelime dördüncü beşinci altıncı", fixedDate)
    ).toBe("2026-12-20_ilk-uc-kelime-dorduncu");

    expect(
      generateFallbackTitle("Avrupa Birliği'nin Çağdaş İklim Politikası!", fixedDate)
    ).toBe("2026-12-20_avrupa-birliginin-cagdas-iklim");

    expect(generateFallbackTitle("   !!!   ", fixedDate)).toBe("2026-12-20_metin");
  });
});

describe("recorder DSP & constraint helpers", () => {
  it("extractFloat32Chunk handles Float32Array, raw ArrayBuffer, and views safely", () => {
    const f32 = new Float32Array([0.25, -0.5, 0.75]);
    expect(extractFloat32Chunk(f32)).toBe(f32);

    const copiedBuffer = f32.buffer.slice(0);
    const fromBuffer = extractFloat32Chunk(copiedBuffer);
    expect(fromBuffer).toBeInstanceOf(Float32Array);
    expect(Array.from(fromBuffer ?? [])).toEqual([0.25, -0.5, 0.75]);

    const view = new Uint8Array(copiedBuffer);
    const fromView = extractFloat32Chunk(view);
    expect(fromView).toBeInstanceOf(Float32Array);
    expect(Array.from(fromView ?? [])).toEqual([0.25, -0.5, 0.75]);

    expect(extractFloat32Chunk(new Float32Array(0))).toBeNull();
    expect(extractFloat32Chunk(new ArrayBuffer(3))).toBeNull();
    expect(extractFloat32Chunk(null)).toBeNull();
    expect(extractFloat32Chunk("invalid")).toBeNull();
  });

  it("downmixInputChannels preserves mono and captures channel-2 audio when channel-1 is silent", () => {
    const monoSrc = new Float32Array([0.2, -0.4, 0.6]);
    const monoOut = downmixInputChannels([monoSrc]);
    expect(Array.from(monoOut)).toEqual(Array.from(monoSrc));
    expect(monoOut).not.toBe(monoSrc);

    const silentLeft = new Float32Array([0, 0, 0, 0]);
    const activeRight = new Float32Array([0.4, -0.6, 0.8, -0.2]);
    const downmixed = downmixInputChannels([silentLeft, activeRight]);
    expect(downmixed[0]).toBeCloseTo(0.2, 6);
    expect(downmixed[1]).toBeCloseTo(-0.3, 6);
    expect(downmixed[2]).toBeCloseTo(0.4, 6);
    expect(downmixed[3]).toBeCloseTo(-0.1, 6);
  });

  it("measureSignalStats detects digital silence and computes active peak/rms", () => {
    expect(measureSignalStats(new Float32Array(0))).toEqual({
      rms: 0,
      peak: 0,
      isSilent: true,
    });
    expect(measureSignalStats(new Float32Array(128))).toEqual({
      rms: 0,
      peak: 0,
      isSilent: true,
    });

    const active = new Float32Array([0.2, -0.5, 0.3, -0.1]);
    const stats = measureSignalStats(active);
    expect(stats.isSilent).toBe(false);
    expect(stats.peak).toBeCloseTo(0.5, 6);
    expect(stats.rms).toBeCloseTo(Math.sqrt((0.04 + 0.25 + 0.09 + 0.01) / 4), 6);
  });

  it("readAppliedConstraints extracts boolean settings and device label from track", () => {
    const fakeStream = {
      getAudioTracks: () => [
        {
          label: "  Studio USB Mic  ",
          getSettings: () => ({
            echoCancellation: false,
            autoGainControl: true,
            noiseSuppression: true,
          }),
        },
      ],
    } as unknown as MediaStream;

    expect(readAppliedConstraints(fakeStream)).toEqual({
      echoCancellation: false,
      autoGainControl: true,
      noiseSuppression: true,
      deviceLabel: "Studio USB Mic",
    });
    expect(readAppliedConstraints(null)).toEqual({});
  });
});

interface MockTrackControl {
  track: {
    enabled: boolean;
    readyState: string;
    label: string;
    stop: ReturnType<typeof vi.fn>;
    getSettings: ReturnType<typeof vi.fn>;
    applyConstraints: ReturnType<typeof vi.fn>;
  };
  stream: MediaStream;
}

function createMockStream(initialSettings: {
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  noiseSuppression?: boolean;
  label?: string;
}): MockTrackControl {
  const settings = {
    echoCancellation: initialSettings.echoCancellation,
    autoGainControl: initialSettings.autoGainControl,
    noiseSuppression: initialSettings.noiseSuppression,
  };
  const track = {
    enabled: true,
    readyState: "live",
    label: initialSettings.label ?? "Mock Studio Mic",
    stop: vi.fn(),
    getSettings: vi.fn(() => ({ ...settings })),
    applyConstraints: vi.fn(async (next: MediaTrackConstraints) => {
      if (typeof next.echoCancellation === "boolean") {
        settings.echoCancellation = next.echoCancellation;
      }
      if (typeof next.autoGainControl === "boolean") {
        settings.autoGainControl = next.autoGainControl;
      }
      if (typeof next.noiseSuppression === "boolean") {
        settings.noiseSuppression = next.noiseSuppression;
      }
    }),
  };

  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;

  return { track, stream };
}

describe("PcmRecorder & MicMonitor integration", () => {
  const originalNavigator = globalThis.navigator;
  const originalAudioContext = globalThis.AudioContext;
  const originalAudioWorkletNode = globalThis.AudioWorkletNode;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: originalAudioContext,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: originalAudioWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: originalRaf,
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: originalCancelRaf,
      configurable: true,
    });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it("captures ArrayBuffer frames from AudioWorkletNode with non-zero silent sink and zero loopback", async () => {
    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => mock.stream),
        },
      },
      configurable: true,
    });

    URL.createObjectURL = vi.fn(() => "blob:mock-worklet");
    URL.revokeObjectURL = vi.fn();

    let createdWorklet: {
      port: { onmessage: ((ev: MessageEvent<unknown>) => void) | null };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    } | null = null;

    class MockWorkletNode {
      public port = { onmessage: null as ((ev: MessageEvent<unknown>) => void) | null };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        setTimeout(() => {
          const payload = new Float32Array([0.3, -0.4, 0.5, -0.2]);
          this.port.onmessage?.({ data: payload.buffer } as MessageEvent<unknown>);
        }, 5);
      });
      public disconnect = vi.fn();
      constructor() {
        createdWorklet = this;
      }
    }

    const gainRecords: number[] = [];

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public audioWorklet = {
        addModule: vi.fn(async () => undefined),
      };
      public resume = vi.fn(async () => {
        this.state = "running";
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn((val: number) => {
            gainRecords.push(val);
          }),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: MockWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    await recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      monitorOutput: true,
    });

    expect(createdWorklet).not.toBeNull();
    expect(gainRecords[0]).toBeGreaterThan(0);
    expect(gainRecords[0]).toBeLessThan(1e-4);

    const recorded = await recorder.stop();
    expect(recorded.captureEngine).toBe("worklet");
    expect(recorded.samples.length).toBe(4);
    expect(recorded.isSilent).toBe(false);
    expect(recorded.peakLevel).toBeCloseTo(0.5, 5);
  });

  it("falls back to ScriptProcessorNode when AudioWorklet delivers zero frames and downmixes channel 2", async () => {
    vi.useFakeTimers();

    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => mock.stream),
        },
      },
      configurable: true,
    });

    URL.createObjectURL = vi.fn(() => "blob:mock-dead-worklet");
    URL.revokeObjectURL = vi.fn();

    class DeadWorkletNode {
      public port = { onmessage: null as ((ev: MessageEvent<unknown>) => void) | null };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn();
      public disconnect = vi.fn();
    }

    let scriptNodeRef: {
      onaudioprocess: ((event: AudioProcessingEvent) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    } | null = null;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public audioWorklet = {
        addModule: vi.fn(async () => undefined),
      };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null,
          connect: vi.fn(() => {
            setTimeout(() => {
              const outCh = new Float32Array([9, 9, 9, 9]);
              node.onaudioprocess?.({
                inputBuffer: {
                  numberOfChannels: 2,
                  getChannelData: (ch: number) =>
                    ch === 0
                      ? new Float32Array([0, 0, 0, 0])
                      : new Float32Array([0.6, -0.8, 0.4, -0.2]),
                },
                outputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => outCh,
                },
              } as unknown as AudioProcessingEvent);
            }, 20);
          }),
          disconnect: vi.fn(),
        };
        scriptNodeRef = node;
        return node;
      });
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: DeadWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    const startPromise = recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    await vi.advanceTimersByTimeAsync(700);
    await startPromise;

    expect(scriptNodeRef).not.toBeNull();

    const recorded = await recorder.stop();
    expect(recorded.captureEngine).toBe("script-processor");
    expect(recorded.samples.length).toBe(4);
    expect(recorded.isSilent).toBe(false);
    expect(recorded.peakLevel).toBeCloseTo(0.4, 5);
  });

  it("rejects explicitly if neither worklet nor script processor produces audio frames", async () => {
    vi.useFakeTimers();

    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => mock.stream),
        },
      },
      configurable: true,
    });

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn(() => ({
        onaudioprocess: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    const startPromise = recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    const rejectionExpectation = expect(startPromise).rejects.toThrow(
      "Mikrofondan ses verisi alınamadı"
    );

    await vi.advanceTimersByTimeAsync(2000);
    await rejectionExpectation;
    expect(recorder.isRecording()).toBe(false);
  });

  it("MicMonitor supports smooth self-monitoring toggle and reports live applied constraints", async () => {
    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      label: "USB Condenser Mic",
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => mock.stream),
        },
      },
      configurable: true,
    });

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn(() => 1),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    const setValueCalls: number[] = [];
    const setTargetCalls: Array<{ target: number; tau: number }> = [];
    let lastMonitorGainValue = -1;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 1.25;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createAnalyser = vi.fn(() => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.2,
        getFloatTimeDomainData: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: {
          get value() {
            return lastMonitorGainValue;
          },
          set value(v: number) {
            lastMonitorGainValue = v;
          },
          setValueAtTime: vi.fn((val: number) => {
            lastMonitorGainValue = val;
            setValueCalls.push(val);
          }),
          cancelScheduledValues: vi.fn(),
          setTargetAtTime: vi.fn((target: number, _time: number, tau: number) => {
            lastMonitorGainValue = target;
            setTargetCalls.push({ target, tau });
          }),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const monitor = new MicMonitor();
    const applied = await monitor.start(
      {
        echoCancellation: true,
        autoGainControl: false,
        noiseSuppression: true,
      },
      () => undefined
    );

    expect(mock.track.applyConstraints).toHaveBeenCalledWith({
      echoCancellation: true,
      autoGainControl: false,
      noiseSuppression: true,
    });
    expect(applied).toEqual({
      echoCancellation: true,
      autoGainControl: false,
      noiseSuppression: true,
      deviceLabel: "USB Condenser Mic",
    });
    expect(monitor.getAppliedConstraints()).toEqual(applied);
    expect(setValueCalls[0]).toBe(0);
    expect(monitor.isMonitorOutputEnabled()).toBe(false);

    monitor.setMonitorOutput(true);
    expect(monitor.isMonitorOutputEnabled()).toBe(true);
    expect(setTargetCalls[0]?.target).toBeCloseTo(0.85, 5);

    monitor.setMonitorOutput(false);
    expect(monitor.isMonitorOutputEnabled()).toBe(false);
    expect(setTargetCalls[1]?.target).toBe(0);

    await monitor.stop();
    expect(monitor.isRunning()).toBe(false);
    expect(lastMonitorGainValue).toBe(0);
  });

  it("PcmRecorder trims pre-roll samples at markSyncStart and captures continuous multi-chunk audio without dropout", async () => {
    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => mock.stream),
        },
      },
      configurable: true,
    });

    URL.createObjectURL = vi.fn(() => "blob:mock-sync-worklet");
    URL.revokeObjectURL = vi.fn();

    const workletHolder: {
      current: {
        port: { onmessage: ((ev: MessageEvent<unknown>) => void) | null };
      } | null;
    } = { current: null };

    class MockWorkletNode {
      public port = { onmessage: null as ((ev: MessageEvent<unknown>) => void) | null };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        setTimeout(() => {
          const preRoll = new Float32Array([0.11, 0.12, 0.13, 0.14]);
          this.port.onmessage?.({ data: preRoll.buffer } as MessageEvent<unknown>);
        }, 2);
      });
      public disconnect = vi.fn();
      constructor() {
        workletHolder.current = this;
      }
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 1000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public audioWorklet = {
        addModule: vi.fn(async () => undefined),
      };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: MockWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    await recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    const extraPreRoll = new Float32Array(500).fill(0.05);
    workletHolder.current?.port.onmessage?.({ data: extraPreRoll.buffer } as MessageEvent<unknown>);
    expect(recorder.getElapsedSec()).toBeCloseTo(0.504, 4);

    const trimmed = recorder.markSyncStart();
    expect(trimmed).toBe(504);
    expect(recorder.getElapsedSec()).toBe(0);

    for (let c = 0; c < 10; c++) {
      const chunk = new Float32Array(500).fill(0.2 + c * 0.05);
      workletHolder.current?.port.onmessage?.({ data: chunk.buffer } as MessageEvent<unknown>);
    }

    expect(recorder.getElapsedSec()).toBeCloseTo(5.0, 4);

    const recorded = await recorder.stop();
    expect(recorded.samples.length).toBe(5000);
    expect(recorded.durationSec).toBeCloseTo(5.0, 4);
    expect(recorded.samples[0]).toBeCloseTo(0.2, 5);
    expect(recorded.samples[4999]).toBeCloseTo(0.65, 5);
    expect(recorded.isSilent).toBe(false);
  });

  it("BoothPlayback invokes onStarted synchronously when source.start fires", async () => {
    const events: string[] = [];

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn(() => 1),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    class MockAudioContext {
      public state: AudioContextState = "suspended";
      public sampleRate = 48000;
      public currentTime = 1.5;
      public destination = {};
      public resume = vi.fn(async () => {
        events.push("resume");
        this.state = "running";
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => ({
        duration: 10,
        sampleRate: 48000,
        length: 480000,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(480000),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when: number, offset: number) => {
          events.push(`start:${when}:${offset}`);
        }),
        stop: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const playback = new BoothPlayback();
    await playback.load(new Uint8Array([1, 2, 3, 4]));
    await playback.prepareContext();
    await playback.play(1, {
      onStarted: () => {
        events.push("onStarted");
      },
    });

    expect(events).toEqual(["resume", "start:1.5:0", "onStarted"]);
    await playback.dispose();
  });

  it("DualTrackPreview aligns waveform peaks on shared timeline, supports solo monitor modes, and schedules sync offsets accurately", async () => {
    const baseSettings: MixSettings = {
      originalGain: 0.3,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: true,
      stereoSplit: false,
    };

    expect(resolvePreviewGains(baseSettings, 1.5, 2.0, "mix")).toEqual({
      originalGain: 0.3 * 1.5,
      translationGain: 0.8 * 2.0,
    });
    expect(resolvePreviewGains(baseSettings, 1.5, 2.0, "original")).toEqual({
      originalGain: 0.8 * 1.5,
      translationGain: 0,
    });
    expect(resolvePreviewGains(baseSettings, 1.5, 2.0, "translation")).toEqual({
      originalGain: 0,
      translationGain: 0.8 * 2.0,
    });

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn(() => 1),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    const rate = 100;
    const origSamples = new Float32Array(2000).fill(0.4);
    const transSamples = new Float32Array(500);
    for (let i = 100; i < 400; i++) {
      transSamples[i] = 0.7;
    }

    let decodeCall = 0;
    const startedSources: Array<{ duration: number; when: number; offset: number }> = [];
    const createdGains: Array<{ gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn>; setTargetAtTime: ReturnType<typeof vi.fn> } }> = [];

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = rate;
      public currentTime = 2.0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        const isOrig = decodeCall++ % 2 === 0;
        const data = isOrig ? origSamples : transSamples;
        return {
          duration: data.length / rate,
          sampleRate: rate,
          length: data.length,
          numberOfChannels: 1,
          getChannelData: () => data,
        };
      });
      public createGain = vi.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: vi.fn((val: number) => {
              node.gain.value = val;
            }),
            setTargetAtTime: vi.fn((val: number) => {
              node.gain.value = val;
            }),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        createdGains.push(node);
        return node;
      });
      public createStereoPanner = vi.fn(() => ({
        pan: {
          value: 0,
          setValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => {
        const src = {
          buffer: null as AudioBuffer | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn((when: number, offset: number) => {
            startedSources.push({
              duration: src.buffer?.duration ?? 0,
              when,
              offset,
            });
          }),
          stop: vi.fn(),
        };
        return src;
      });
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    const loaded = await preview.load(
      new Uint8Array([1]),
      new Uint8Array([2]),
      20,
      { ...baseSettings, normalize: false }
    );

    expect(loaded.originalDurationSec).toBe(20);
    expect(loaded.translationDurationSec).toBe(5);
    expect(loaded.durationSec).toBe(20);
    expect(loaded.translationPeaks[0]).toBe(0);
    expect(loaded.translationPeaks[1]).toBeCloseTo(0.7, 5);
    expect(loaded.translationPeaks[3]).toBeCloseTo(0.7, 5);
    for (let i = 5; i < 20; i++) {
      expect(loaded.translationPeaks[i]).toBe(0);
    }

    preview.updateSettings({ ...baseSettings, normalize: false, syncOffsetMs: 2000 });
    const shiftedPeaks = preview.getTranslationPeaks();
    expect(shiftedPeaks[0]).toBe(0);
    expect(shiftedPeaks[1]).toBe(0);
    expect(shiftedPeaks[2]).toBe(0);
    expect(shiftedPeaks[3]).toBeCloseTo(0.7, 5);

    await preview.play(0);
    expect(startedSources).toEqual([
      { duration: 20, when: 2.0, offset: 0 },
      { duration: 5, when: 4.0, offset: 0 },
    ]);

    preview.setMonitorMode("translation");
    expect(createdGains[0].gain.value).toBe(0);
    expect(createdGains[1].gain.value).toBeCloseTo(0.8, 5);

    startedSources.length = 0;
    await preview.play(10);
    expect(startedSources).toEqual([
      { duration: 20, when: 2.0, offset: 10 },
    ]);

    await preview.dispose();
  });
});
