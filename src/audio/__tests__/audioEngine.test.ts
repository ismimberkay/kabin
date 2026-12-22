import { afterEach, describe, expect, it, vi } from "vitest";
import type { MixSettings } from "../../types/app";
import { SAMPLE_SPEECHES, SPEED_PRESETS } from "../../types/app";
import {
  assertAppSettings,
  assertArrayBuffer,
  assertSessionMetadata,
  assertTtsResult,
  pickDirectory,
  pickExternalAudioFile,
  pickSourceFile,
} from "../../lib/tauriApi";
import {
  attachMixWorker,
  handleMixWorkerMessage,
  type MixWorkerRequest,
  type MixWorkerResponse,
  type WorkerGlobalScopeLike as MixWorkerScopeLike,
} from "../mixWorker";
import {
  computeEqualPowerPanGains,
  computeRms,
  createSoftLimitCurve,
  extractTimelineWaveformPeaks,
  extractWaveformPeaks,
  MAX_OFFLINE_MIX_SAMPLE_RATE,
  mixAndEncodeWavAsync,
  mixToPcm,
  mixTracksOffline,
  normalizeRms,
  resampleAudio,
  resampleLinear,
  softLimit,
  STEREO_SPLIT_ORIGINAL_PAN,
  STEREO_SPLIT_TRANSLATION_PAN,
} from "../mixer";
import {
  BoothPlayback,
  DualTrackPreview,
  MIN_LOOP_SPAN_SEC,
  resolvePreviewGains,
} from "../syncPlayer";
import {
  computeMaxRecordingDurationSec,
  computeMaxRecordingSamples,
  computeRoundTripLatencyMs,
  downmixInputChannels,
  extractFloat32Chunk,
  MAX_RECORDING_DURATION_SEC,
  MAX_SESSION_AUDIO_BYTES,
  measureSignalStats,
  MicMonitor,
  PCM_WORKLET_URL,
  PcmRecorder,
  readAppliedConstraints,
  RECORDING_BITS_PER_SAMPLE,
  RECORDING_CHANNELS,
  WAV_HEADER_HEADROOM_BYTES,
  WORKLET_BATCH_SIZE,
} from "../recorder";
import {
  computeActiveParagraphIndex,
  generateFallbackTitle,
  splitParagraphs,
} from "../textProgress";
import {
  assertWavWithinSessionLimit,
  base64ToUint8,
  encodeMonoWav,
  encodeMonoWavAsync,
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

  it("chunked uint8ToBase64 matches standard reference base64 byte-for-byte on large unaligned buffers", () => {
    const size = 250_003;
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      data[i] = (i * 73 + 19) & 0xff;
    }
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let expected = "";
    for (let i = 0; i < data.length; i += 3) {
      const b0 = data[i];
      const b1 = i + 1 < data.length ? data[i + 1] : 0;
      const b2 = i + 2 < data.length ? data[i + 2] : 0;
      const triplet = (b0 << 16) | (b1 << 8) | b2;
      expected += alphabet[(triplet >> 18) & 63];
      expected += alphabet[(triplet >> 12) & 63];
      expected += i + 1 < data.length ? alphabet[(triplet >> 6) & 63] : "=";
      expected += i + 2 < data.length ? alphabet[triplet & 63] : "=";
    }
    expect(uint8ToBase64(data)).toBe(expected);
  });

  it("encodeMonoWavAsync produces identical WAV bytes as sync encoder without duplicate base64", async () => {
    const samples = new Float32Array([0, 0.25, -0.5, 0.75, -0.1]);
    const syncBytes = encodeMonoWav(samples, 48000);
    const asyncResult = await encodeMonoWavAsync(samples, 48000);
    expect(asyncResult.wavBytes).toEqual(syncBytes);
    expect("wavBase64" in asyncResult).toBe(false);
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
    expect("wavBase64" in result).toBe(false);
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

  it("applies equal-power stereo split panning weights matching StereoPannerNode and outputs 2-channel WAV", () => {
    const rate = 1000;
    const original = new Float32Array(100).fill(0.5);
    const silent = new Float32Array(100);

    const origPan = computeEqualPowerPanGains(STEREO_SPLIT_ORIGINAL_PAN);
    const transPan = computeEqualPowerPanGains(STEREO_SPLIT_TRANSLATION_PAN);

    expect(origPan.left).toBeCloseTo(Math.cos(((STEREO_SPLIT_ORIGINAL_PAN + 1) / 2) * (Math.PI / 2)), 6);
    expect(origPan.right).toBeCloseTo(Math.sin(((STEREO_SPLIT_ORIGINAL_PAN + 1) / 2) * (Math.PI / 2)), 6);
    expect(transPan.left).toBeCloseTo(Math.cos(((STEREO_SPLIT_TRANSLATION_PAN + 1) / 2) * (Math.PI / 2)), 6);
    expect(transPan.right).toBeCloseTo(Math.sin(((STEREO_SPLIT_TRANSLATION_PAN + 1) / 2) * (Math.PI / 2)), 6);

    const origOnly = mixTracksOffline(original, rate, silent, rate, {
      ...baseSettings,
      stereoSplit: true,
    });
    const origView = new DataView(origOnly.wavBytes.buffer);
    expect(origView.getUint16(22, true)).toBe(2);
    const origPcm = readInt16Samples(origOnly.wavBytes);
    expect(origPcm[0] / 32767).toBeCloseTo(0.5 * origPan.left, 3);
    expect(origPcm[1] / 32767).toBeCloseTo(0.5 * origPan.right, 3);

    const translation = new Float32Array(100).fill(0.5);
    const transOnly = mixTracksOffline(silent, rate, translation, rate, {
      ...baseSettings,
      stereoSplit: true,
    });
    const transPcm = readInt16Samples(transOnly.wavBytes);
    expect(transPcm[0] / 32767).toBeCloseTo(0.5 * transPan.left, 3);
    expect(transPcm[1] / 32767).toBeCloseTo(0.5 * transPan.right, 3);

    const pcmResult = mixToPcm(original, rate, silent, rate, {
      ...baseSettings,
      stereoSplit: true,
    });
    expect(pcmResult.channels).toBe(2);
    expect(pcmResult.left?.[0]).toBeCloseTo(0.5 * origPan.left, 5);
    expect(pcmResult.right?.[0]).toBeCloseTo(0.5 * origPan.right, 5);
  });

  it("caps 96 kHz input to 48 kHz and anti-aliases out-of-band energy during decimation", async () => {
    expect(MAX_OFFLINE_MIX_SAMPLE_RATE).toBe(48000);
    const srcRate = 96000;
    const len = 9600;
    const highFreq = new Float32Array(len);
    const lowFreq = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      highFreq[i] = Math.sin((2 * Math.PI * 36000 * i) / srcRate) * 0.8;
      lowFreq[i] = Math.sin((2 * Math.PI * 1000 * i) / srcRate) * 0.5;
    }

    const downHigh = resampleAudio(highFreq, srcRate, 48000);
    const downLow = resampleAudio(lowFreq, srcRate, 48000);
    expect(downHigh.length).toBe(4800);
    expect(downLow.length).toBe(4800);

    const interiorHigh = downHigh.subarray(200, 4600);
    const interiorLow = downLow.subarray(200, 4600);
    expect(computeRms(interiorHigh)).toBeLessThan(0.01);
    expect(computeRms(interiorLow)).toBeGreaterThan(0.32);

    const mixed = mixTracksOffline(highFreq, srcRate, new Float32Array(len), srcRate, {
      ...baseSettings,
      originalGain: 1.0,
      translationGain: 0,
    });
    const view = new DataView(mixed.wavBytes.buffer);
    expect(view.getUint32(24, true)).toBe(48000);

    const asyncMixed = await mixAndEncodeWavAsync(lowFreq, srcRate, new Float32Array(len), srcRate, {
      ...baseSettings,
      originalGain: 1.0,
      translationGain: 0,
    });
    expect(asyncMixed.wavBytes).toEqual(
      mixTracksOffline(lowFreq, srcRate, new Float32Array(len), srcRate, {
        ...baseSettings,
        originalGain: 1.0,
        translationGain: 0,
      }).wavBytes
    );
  });

  it("createSoftLimitCurve mirrors softLimit transfer function and stays bounded within [-1, 1]", () => {
    const driveHeadroom = 4;
    const curve = createSoftLimitCurve(4097, driveHeadroom);
    expect(curve.length).toBe(4097);
    expect(curve[2048]).toBeCloseTo(0, 5);
    const idxHot = Math.round(((1.5 / driveHeadroom + 1) / 2) * (curve.length - 1));
    expect(curve[idxHot]).toBeCloseTo(softLimit(1.5), 3);
    for (let i = 0; i < curve.length; i++) {
      expect(Math.abs(curve[i])).toBeLessThanOrEqual(1.0);
    }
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

  it("hardens computeRms, normalizeRms, resampleAudio, mixToPcm, and extractWaveformPeaks against NaN/Infinity", () => {
    const dirty = new Float32Array([Number.NaN, 0.5, Number.POSITIVE_INFINITY, -0.5, Number.NEGATIVE_INFINITY]);
    expect(computeRms(dirty)).toBeCloseTo(Math.sqrt((0.25 + 0.25) / 5), 5);

    const normalized = normalizeRms(dirty, 0.14);
    for (let i = 0; i < normalized.length; i++) {
      expect(Number.isFinite(normalized[i])).toBe(true);
    }
    expect(normalized[0]).toBe(0);
    expect(normalized[2]).toBe(0);
    expect(normalized[4]).toBe(0);
    expect(Math.abs(normalized[1])).toBeGreaterThan(0);

    const allDirty = new Float32Array([Number.NaN, Number.POSITIVE_INFINITY]);
    const normalizedDirty = normalizeRms(allDirty, 0.14);
    expect(Array.from(normalizedDirty)).toEqual([0, 0]);

    const source = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    expect(Array.from(resampleAudio(source, Number.NaN, 48000))).toEqual(Array.from(source));
    expect(Array.from(resampleAudio(source, 48000, Number.POSITIVE_INFINITY))).toEqual(Array.from(source));

    const orig = new Float32Array([Number.NaN, 0.2, Number.POSITIVE_INFINITY, 0.2]);
    const trans = new Float32Array([0.4, Number.NEGATIVE_INFINITY, 0.4, 0.4]);
    const mixed = mixToPcm(orig, 48000, trans, 48000, {
      originalGain: 1,
      translationGain: 1,
      syncOffsetMs: Number.NaN,
      normalize: true,
      stereoSplit: false,
    });
    expect(mixed.frameCount).toBe(4);
    expect(Number.isFinite(mixed.peakLevel)).toBe(true);
    expect(mixed.mono![0]).toBeGreaterThan(0.1);
    expect(mixed.mono![1]).toBeGreaterThan(0.1);
    expect(mixed.mono![2]).toBeGreaterThan(0.1);

    const mixedStereo = mixToPcm(orig, 48000, trans, 48000, {
      originalGain: 1,
      translationGain: 1,
      syncOffsetMs: Number.POSITIVE_INFINITY,
      normalize: false,
      stereoSplit: true,
    });
    expect(mixedStereo.frameCount).toBe(4);
    expect(mixedStereo.left![0]).toBeGreaterThan(0.1);
    expect(mixedStereo.right![0]).toBeGreaterThan(0.1);

    const peaks = extractWaveformPeaks(new Float32Array([Number.POSITIVE_INFINITY, 0.4, Number.NaN, 0.6]), 2);
    expect(peaks[0]).toBeCloseTo(0.4, 5);
    expect(peaks[1]).toBeCloseTo(0.6, 5);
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
    expect(createdGains[1].gain.value).toBeCloseTo(0.8 * Math.SQRT2, 5);

    startedSources.length = 0;
    await preview.play(10);
    expect(startedSources).toEqual([
      { duration: 20, when: 2.0, offset: 10 },
    ]);

    await preview.dispose();
  });

  it("PcmRecorder batches worklet frames at 2048 samples and aborts cleanly via runToken if stop() fires during startup", async () => {
    expect(WORKLET_BATCH_SIZE).toBe(2048);
    const workletUrl = new URL("../../../public/pcm-recorder-worklet.js", import.meta.url);
    const fsSpecifier: string = "node:fs";
    const fsMod = (await import(fsSpecifier)) as {
      readFileSync: (url: URL, encoding: string) => string;
    };
    const workletSource = fsMod.readFileSync(workletUrl, "utf8");
    expect(workletSource).toContain("2048");

    const mock = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    let resolveMic!: (stream: MediaStream) => void;
    const micPromise = new Promise<MediaStream>((resolve) => {
      resolveMic = resolve;
    });

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(() => micPromise),
        },
      },
      configurable: true,
    });

    const recorder = new PcmRecorder();
    const startPromise = recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    await recorder.stop();
    resolveMic(mock.stream);

    await expect(startPromise).rejects.toThrow("Kayıt başlatılırken durduruldu.");
    expect(mock.track.stop).toHaveBeenCalled();
    expect(recorder.isRecording()).toBe(false);
  });

  it("PcmRecorder supports setMuted(true), external shared AudioContext, subscribeLevels, and recommendedSyncOffsetMs", async () => {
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

    URL.createObjectURL = vi.fn(() => "blob:mock-mute-worklet");
    URL.revokeObjectURL = vi.fn();

    const workletHolder: {
      current: {
        port: {
          onmessage: ((ev: MessageEvent<unknown>) => void) | null;
          postMessage: ReturnType<typeof vi.fn>;
        };
      } | null;
    } = { current: null };

    class MockWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn(),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        setTimeout(() => {
          const first = new Float32Array(100).fill(0.5);
          this.port.onmessage?.({ data: first.buffer } as MessageEvent<unknown>);
        }, 2);
      });
      public disconnect = vi.fn();
      constructor() {
        workletHolder.current = this;
      }
    }

    const externalCloseSpy = vi.fn(async () => undefined);
    const sharedCtx = {
      state: "running" as AudioContextState,
      sampleRate: 1000,
      currentTime: 0,
      baseLatency: 0.015,
      outputLatency: 0.025,
      destination: {},
      onstatechange: null as (() => void) | null,
      audioWorklet: {
        addModule: vi.fn(async () => undefined),
      },
      resume: vi.fn(async () => undefined),
      close: externalCloseSpy,
      createMediaStreamSource: vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createScriptProcessor: vi.fn(),
    } as unknown as AudioContext;

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: MockWorkletNode,
      configurable: true,
    });

    const receivedLevels: Array<{ rms: number; peak: number; clipping: boolean }> = [];
    const recorder = new PcmRecorder();
    const unsub = recorder.subscribeLevels((lv) => receivedLevels.push(lv));

    await recorder.start(
      {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
        externalContext: sharedCtx,
      },
      undefined
    );

    recorder.setMuted(true);
    expect(recorder.isMuted()).toBe(true);
    const mutedChunk = new Float32Array(200).fill(0.75);
    workletHolder.current?.port.onmessage?.({ data: mutedChunk.buffer } as MessageEvent<unknown>);

    recorder.setMuted(false);
    expect(recorder.isMuted()).toBe(false);
    const liveChunk = new Float32Array(100).fill(0.3);
    workletHolder.current?.port.onmessage?.({ data: liveChunk.buffer } as MessageEvent<unknown>);

    const recorded = await recorder.stop();
    unsub();

    expect(externalCloseSpy).not.toHaveBeenCalled();
    expect(recorded.samples.length).toBe(400);
    expect(recorded.durationSec).toBeCloseTo(0.4, 4);
    expect(recorded.samples[0]).toBeCloseTo(0.5, 5);
    for (let i = 100; i < 300; i++) {
      expect(recorded.samples[i]).toBe(0);
    }
    expect(recorded.samples[350]).toBeCloseTo(0.3, 5);
    expect(recorded.recommendedSyncOffsetMs).toBeLessThanOrEqual(-40);
    expect(receivedLevels.length).toBeGreaterThan(0);
  });

  it("MicMonitor subscribeLevels delivers live levels without React setState and stops on unsubscribe", async () => {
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

    const rafHolder: { current: (() => void) | null } = { current: null };
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn((cb: () => void) => {
        rafHolder.current = cb;
        return 1;
      }),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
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
        fftSize: 16,
        smoothingTimeConstant: 0.2,
        getFloatTimeDomainData: vi.fn((buf: Float32Array) => {
          buf.fill(0.5);
        }),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const monitor = new MicMonitor();
    const seen: number[] = [];
    const unsub = monitor.subscribeLevels((lv) => seen.push(lv.peak));

    await monitor.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    rafHolder.current?.();
    expect(seen.length).toBe(1);
    expect(seen[0]).toBeCloseTo(0.5, 4);

    unsub();
    rafHolder.current?.();
    expect(seen.length).toBe(1);

    await monitor.dispose();
  });

  it("DualTrackPreview uses one AudioContext for load+playback, wires WaveShaper limiter, supports playbackRate and A-B loop", async () => {
    const rafHolder: { current: (() => void) | null } = { current: null };
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn((cb: () => void) => {
        rafHolder.current = cb;
        return 1;
      }),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    const rate = 100;
    const origSamples = new Float32Array(1000).fill(0.4);
    const transSamples = new Float32Array(1000).fill(0.3);
    let decodeIdx = 0;
    let ctxCount = 0;
    let waveShaperCreated = false;
    const ctxHolder: { current: MockAudioContext | null } = { current: null };
    const playbackRates: number[] = [];
    const startOffsets: number[] = [];

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = rate;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        const data = decodeIdx++ % 2 === 0 ? origSamples : transSamples;
        return {
          duration: 10,
          sampleRate: rate,
          length: 1000,
          numberOfChannels: 1,
          getChannelData: () => data,
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createWaveShaper = vi.fn(() => {
        waveShaperCreated = true;
        return {
          curve: null as Float32Array | null,
          oversample: "none" as OverSampleType,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      });
      public createBufferSource = vi.fn(() => {
        const src = {
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn((_when: number, offset: number) => {
            playbackRates.push(src.playbackRate.value);
            startOffsets.push(offset);
          }),
          stop: vi.fn(),
        };
        return src;
      });
      constructor() {
        ctxCount += 1;
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20);
    expect(ctxCount).toBe(1);

    preview.setPlaybackRate(1.5);
    expect(preview.getPlaybackRate()).toBe(1.5);
    preview.setLoopRange(2, 5);
    expect(preview.getLoopRange()).toEqual({ startSec: 2, endSec: 5 });

    await preview.play(2);
    expect(ctxCount).toBe(1);
    expect(waveShaperCreated).toBe(true);
    expect(playbackRates[0]).toBe(1.5);

    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 2.5;
    }
    rafHolder.current?.();
    await Promise.resolve();
    expect(startOffsets[startOffsets.length - 1]).toBe(2);

    preview.setLoopRange(null, null);
    expect(preview.getLoopRange()).toEqual({ startSec: null, endSec: null });
    await preview.dispose();
  });

  it("PcmRecorder tears down stream and owned AudioContext when stop() fires during worklet probe", async () => {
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

    URL.createObjectURL = vi.fn(() => "blob:mock-abort-probe");
    URL.revokeObjectURL = vi.fn();

    const closeSpy = vi.fn(async () => undefined);

    class SlowWorkletNode {
      public port = { onmessage: null as ((ev: MessageEvent<unknown>) => void) | null, postMessage: vi.fn() };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn();
      public disconnect = vi.fn();
    }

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
      public close = closeSpy;
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: SlowWorkletNode,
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
    const expectation = expect(startPromise).rejects.toThrow("Kayıt başlatılırken durduruldu.");

    await vi.advanceTimersByTimeAsync(100);
    await recorder.stop();
    await expectation;

    expect(mock.track.stop).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalled();
    expect(recorder.isRecording()).toBe(false);
  });

  it("computeRoundTripLatencyMs uses only steady-state audio latency and ignores slow startup or 600ms worklet fallback", async () => {
    expect(computeRoundTripLatencyMs(null)).toEqual({
      roundTripLatencyMs: 0,
      recommendedSyncOffsetMs: 0,
    });
    expect(
      computeRoundTripLatencyMs({
        baseLatency: 0.012,
        outputLatency: 0.018,
      } as unknown as AudioContext)
    ).toEqual({
      roundTripLatencyMs: 30,
      recommendedSyncOffsetMs: -30,
    });
    expect(
      computeRoundTripLatencyMs({
        baseLatency: 0.4,
        outputLatency: 0.4,
      } as unknown as AudioContext)
    ).toEqual({
      roundTripLatencyMs: 800,
      recommendedSyncOffsetMs: -500,
    });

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

    class DeadWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn(),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn();
      public disconnect = vi.fn();
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public baseLatency = 0.01;
      public outputLatency = 0.02;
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
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null,
          connect: vi.fn(() => {
            setTimeout(() => {
              const outCh = new Float32Array(4);
              node.onaudioprocess?.({
                inputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => new Float32Array([0.2, 0.3, -0.2, 0.1]),
                },
                outputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => outCh,
                },
              } as unknown as AudioProcessingEvent);
            }, 15);
          }),
          disconnect: vi.fn(),
        };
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
    const started = await startPromise;

    expect(started.recommendedSyncOffsetMs).toBe(-30);
    const recorded = await recorder.stop();
    expect(recorded.captureEngine).toBe("script-processor");
    expect(recorded.roundTripLatencyMs).toBe(30);
    expect(recorded.recommendedSyncOffsetMs).toBe(-30);
    expect(recorded.startLatencyMs).toBeLessThan(100);
  });

  it("PcmRecorder loads static /pcm-recorder-worklet.js once per AudioContext via WeakSet and manages statechange listener on shared context", async () => {
    expect(PCM_WORKLET_URL).toBe("/pcm-recorder-worklet.js");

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

    const createObjectUrlSpy = vi.fn(() => "blob:should-not-be-called");
    URL.createObjectURL = createObjectUrlSpy;

    class MockWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          if (msg && typeof msg === "object" && (msg as { type?: string }).type === "flush") {
            queueMicrotask(() => {
              this.port.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
            });
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        setTimeout(() => {
          const buf = new Float32Array([0.2, -0.2, 0.3, -0.3]).buffer;
          this.port.onmessage?.({ data: { type: "pcm", buffer: buf } } as MessageEvent<unknown>);
        }, 2);
      });
      public disconnect = vi.fn();
    }

    const addModuleSpy = vi.fn(async () => undefined);
    const addEventListenerSpy = vi.fn();
    const removeEventListenerSpy = vi.fn();

    const sharedCtx = {
      state: "running" as AudioContextState,
      sampleRate: 48000,
      currentTime: 0,
      destination: {},
      onstatechange: null as (() => void) | null,
      addEventListener: addEventListenerSpy,
      removeEventListener: removeEventListenerSpy,
      audioWorklet: {
        addModule: addModuleSpy,
      },
      resume: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      createMediaStreamSource: vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createGain: vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createScriptProcessor: vi.fn(),
    } as unknown as AudioContext;

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: MockWorkletNode,
      configurable: true,
    });

    const first = new PcmRecorder();
    await first.start(
      {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
      undefined,
      sharedCtx
    );
    const rec1 = await first.stop();
    expect(rec1.captureEngine).toBe("worklet");

    const second = new PcmRecorder();
    await second.start(
      {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
      undefined,
      sharedCtx
    );
    const rec2 = await second.stop();
    expect(rec2.captureEngine).toBe("worklet");

    expect(createObjectUrlSpy).not.toHaveBeenCalled();
    expect(addModuleSpy).toHaveBeenCalledTimes(1);
    expect(addModuleSpy).toHaveBeenCalledWith("/pcm-recorder-worklet.js");
    expect(addEventListenerSpy).toHaveBeenCalledTimes(2);
    expect(removeEventListenerSpy).toHaveBeenCalledTimes(2);
  });

  it("PcmRecorder.stop() awaits async worklet flush handshake and preserves trailing samples plus finite VU", async () => {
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

    const postedMessages: unknown[] = [];
    const workletHolder: { current: MockWorkletNode | null } = { current: null };

    class MockWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          postedMessages.push(msg);
          if (msg && typeof msg === "object" && (msg as { type?: string }).type === "flush") {
            setTimeout(() => {
              const tail = new Float32Array(123).fill(0.42);
              this.port.onmessage?.({
                data: { type: "pcm", buffer: tail.buffer },
              } as MessageEvent<unknown>);
              this.port.onmessage?.({
                data: { type: "flushed" },
              } as MessageEvent<unknown>);
            }, 5);
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        setTimeout(() => {
          const initial = new Float32Array([0.5, Number.NaN, Number.POSITIVE_INFINITY, -0.5]);
          this.port.onmessage?.({
            data: { type: "pcm", buffer: initial.buffer },
          } as MessageEvent<unknown>);
        }, 2);
      });
      public disconnect = vi.fn();
      constructor() {
        workletHolder.current = this;
      }
    }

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
        gain: { value: 1, setValueAtTime: vi.fn() },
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

    const vuSnapshots: Array<{ rms: number; peak: number; clipping: boolean }> = [];
    const recorder = new PcmRecorder();
    await recorder.start(
      {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
      (lv) => vuSnapshots.push(lv)
    );

    recorder.setMuted(true);
    const workletRamped = new Float32Array([0.3, 0.15, 0, 0]);
    workletHolder.current?.port.onmessage?.({
      data: { type: "pcm", buffer: workletRamped.buffer },
    } as MessageEvent<unknown>);
    recorder.setMuted(false);

    const recorded = await recorder.stop();

    expect(postedMessages).toContainEqual({ type: "mute", muted: true });
    expect(postedMessages).toContainEqual({ type: "mute", muted: false });
    expect(postedMessages).toContainEqual({ type: "flush" });
    expect(recorded.samples.length).toBe(4 + 4 + 123);
    expect(recorded.samples[4]).toBeCloseTo(0.3, 5);
    expect(recorded.samples[recorded.samples.length - 1]).toBeCloseTo(0.42, 5);
    for (const lv of vuSnapshots) {
      expect(Number.isFinite(lv.rms)).toBe(true);
      expect(Number.isFinite(lv.peak)).toBe(true);
    }
  });

  it("DualTrackPreview compensates mono StereoPannerNode -3.01dB drop by Math.SQRT2, cancels scheduled values, and guards onProgress re-entry", async () => {
    let nextRafId = 10;
    const rafCallbacks = new Map<number, () => void>();
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn((cb: () => void) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      }),
      configurable: true,
    });
    const cancelRafSpy = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: cancelRafSpy,
      configurable: true,
    });

    const gainNodes: Array<{
      gain: {
        value: number;
        setValueAtTime: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
      };
    }> = [];
    const pannerNodes: Array<{
      pan: {
        value: number;
        setValueAtTime: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
      };
    }> = [];
    const ctxHolder: { current: MockAudioContext | null } = { current: null };
    let decodeIdx = 0;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 10,
          sampleRate: 100,
          length: 1000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(1000).fill(decodeIdx % 2 === 1 ? 0.5 : 0.25),
        };
      });
      public createGain = vi.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: vi.fn((v: number) => {
              node.gain.value = v;
            }),
            setTargetAtTime: vi.fn((v: number) => {
              node.gain.value = v;
            }),
            cancelScheduledValues: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        gainNodes.push(node);
        return node;
      });
      public createStereoPanner = vi.fn(() => {
        const node = {
          pan: {
            value: 0,
            setValueAtTime: vi.fn((v: number) => {
              node.pan.value = v;
            }),
            setTargetAtTime: vi.fn((v: number) => {
              node.pan.value = v;
            }),
            cancelScheduledValues: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        pannerNodes.push(node);
        return node;
      });
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }));
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, {
      originalGain: 0.4,
      translationGain: 0.7,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    });

    await preview.play(0);
    expect(gainNodes[0].gain.value).toBeCloseTo(0.4 * Math.SQRT2, 6);
    expect(gainNodes[1].gain.value).toBeCloseTo(0.7 * Math.SQRT2, 6);
    expect(gainNodes[0].gain.value * Math.SQRT1_2).toBeCloseTo(0.4, 6);
    expect(gainNodes[1].gain.value * Math.SQRT1_2).toBeCloseTo(0.7, 6);

    preview.updateSettings({
      originalGain: 0.4,
      translationGain: 0.7,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: true,
    });
    expect(gainNodes[0].gain.cancelScheduledValues).toHaveBeenCalled();
    expect(pannerNodes[0].pan.cancelScheduledValues).toHaveBeenCalled();
    expect(gainNodes[0].gain.value).toBeCloseTo(0.4, 6);
    expect(gainNodes[1].gain.value).toBeCloseTo(0.7, 6);

    let reentered = false;
    await preview.play(0, undefined, {
      onProgress: () => {
        if (!reentered) {
          reentered = true;
          preview.pause();
        }
      },
    });
    const activeRafIds = Array.from(rafCallbacks.keys());
    const latestId = activeRafIds[activeRafIds.length - 1];
    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 1;
    }
    const rafCountBefore = rafCallbacks.size;
    rafCallbacks.get(latestId)?.();
    expect(preview.isPlaying()).toBe(false);
    expect(rafCallbacks.size).toBeLessThan(rafCountBefore);

    await preview.dispose();
  });

  it("BoothPlayback.play() checks playToken across await prepareContext() and aborts cleanly on dispose()", async () => {
    let resolveResume!: () => void;
    const startSpy = vi.fn();

    class MockAudioContext {
      public state: AudioContextState = "suspended";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveResume = () => {
              this.state = "running";
              resolve();
            };
          })
      );
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => ({
        duration: 5,
        sampleRate: 48000,
        length: 240000,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(240000),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: startSpy,
        stop: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const playback = new BoothPlayback();
    await playback.load(new Uint8Array([1, 2, 3]));
    const playPromise = playback.play(1);
    const disposePromise = playback.dispose();
    resolveResume();

    await expect(playPromise).resolves.toBeUndefined();
    await disposePromise;
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("worker timeouts and postMessage errors reject without silent sync fallback and terminate workers", async () => {
    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class HangingWorker {
      public onmessage: ((ev: MessageEvent<unknown>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public postMessage = vi.fn();
      public terminate = terminateSpy;
    }

    Object.defineProperty(globalThis, "Worker", {
      value: HangingWorker,
      configurable: true,
    });

    try {
      const samples = new Float32Array([0.1, -0.1, 0.2, -0.2]);
      const settings: MixSettings = {
        originalGain: 0.5,
        translationGain: 0.8,
        syncOffsetMs: 0,
        normalize: false,
        stereoSplit: false,
      };

      await expect(
        mixAndEncodeWavAsync(samples, 1000, samples, 1000, settings, { timeoutMs: 15 })
      ).rejects.toMatchObject({ name: "TimeoutError" });

      await expect(
        encodeMonoWavAsync(samples, 1000, { timeoutMs: 15 })
      ).rejects.toMatchObject({ name: "TimeoutError" });

      expect(terminateSpy).toHaveBeenCalledTimes(2);

      const postThrowTerminateSpy = vi.fn();
      class ThrowingPostWorker {
        public onmessage: ((ev: MessageEvent<unknown>) => void) | null = null;
        public onerror: ((ev: ErrorEvent) => void) | null = null;
        public onmessageerror: (() => void) | null = null;
        public postMessage = vi.fn(() => {
          throw new Error("postMessage failed");
        });
        public terminate = postThrowTerminateSpy;
      }

      Object.defineProperty(globalThis, "Worker", {
        value: ThrowingPostWorker,
        configurable: true,
      });

      await expect(
        mixAndEncodeWavAsync(samples, 1000, samples, 1000, settings)
      ).rejects.toThrow("postMessage failed");
      expect(postThrowTerminateSpy).toHaveBeenCalledTimes(1);

      class UnsupportedWorker {
        constructor() {
          throw new Error("Worker unavailable");
        }
      }

      Object.defineProperty(globalThis, "Worker", {
        value: UnsupportedWorker,
        configurable: true,
      });

      const fallbackRes = await encodeMonoWavAsync(samples, 1000);
      expect(fallbackRes.wavBytes.length).toBeGreaterThan(44);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("public/pcm-recorder-worklet.js performs sample-accurate 5ms cosine mute ramp, flushes tail, and stops process()", async () => {
    const workletUrl = new URL("../../../public/pcm-recorder-worklet.js", import.meta.url);
    const fsSpecifier: string = "node:fs";
    const fsMod = (await import(fsSpecifier)) as {
      readFileSync: (url: URL, encoding: string) => string;
    };
    const source = fsMod.readFileSync(workletUrl, "utf8");

    let registeredName = "";
    let RegisteredClass: (new () => {
      port: {
        onmessage: ((ev: { data: unknown }) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      };
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    }) | null = null;

    class BaseAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: vi.fn(),
      };
    }

    const runWorklet = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      "sampleRate",
      source
    );
    runWorklet(
      BaseAudioWorkletProcessor,
      (name: string, ctor: typeof RegisteredClass) => {
        registeredName = name;
        RegisteredClass = ctor;
      },
      10000
    );

    expect(registeredName).toBe("kabin-pcm-recorder-processor");
    expect(RegisteredClass).not.toBeNull();

    const processor = new RegisteredClass!();
    const outBuf = [new Float32Array(128)];
    const ones = new Float32Array(128).fill(1);

    expect(processor.process([[ones]], [outBuf])).toBe(true);
    processor.port.onmessage?.({ data: { type: "mute", muted: true } });
    expect(processor.process([[ones]], [outBuf])).toBe(true);
    processor.port.onmessage?.({ data: { type: "mute", muted: false } });
    expect(processor.process([[ones]], [outBuf])).toBe(true);

    processor.port.onmessage?.({ data: { type: "flush" } });
    expect(processor.process([[ones]], [outBuf])).toBe(false);

    const calls = processor.port.postMessage.mock.calls;
    expect(calls.length).toBe(2);
    const pcmMsg = calls[0][0] as { type: string; buffer: ArrayBuffer };
    expect(pcmMsg.type).toBe("pcm");
    const flushedSamples = new Float32Array(pcmMsg.buffer);
    expect(flushedSamples.length).toBe(384);
    expect(flushedSamples[0]).toBeCloseTo(1, 5);
    expect(flushedSamples[127]).toBeCloseTo(1, 5);
    expect(flushedSamples[128 + 25]).toBeGreaterThan(0.1);
    expect(flushedSamples[128 + 25]).toBeLessThan(0.9);
    expect(flushedSamples[128 + 55]).toBeCloseTo(0, 5);
    expect(flushedSamples[256 + 25]).toBeGreaterThan(0.1);
    expect(flushedSamples[256 + 25]).toBeLessThan(0.9);
    expect(flushedSamples[383]).toBeCloseTo(1, 5);
    expect(calls[1][0]).toEqual({ type: "flushed" });
  });

  it("MicMonitor.start() and PcmRecorder.start() stop mic tracks and close owned AudioContext on startup exception", async () => {
    const mock1 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    const mock2 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    let callIdx = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => (callIdx++ === 0 ? mock1.stream : mock2.stream)),
        },
      },
      configurable: true,
    });

    const closeSpy = vi.fn(async () => undefined);
    class FailingAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = closeSpy;
      public createMediaStreamSource = vi.fn(() => {
        throw new Error("source init failed");
      });
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: FailingAudioContext,
      configurable: true,
    });

    const monitor = new MicMonitor();
    await expect(
      monitor.start({
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      })
    ).rejects.toThrow("source init failed");
    expect(mock1.track.stop).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    const recorder = new PcmRecorder();
    await expect(
      recorder.start({
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      })
    ).rejects.toThrow("source init failed");
    expect(mock2.track.stop).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });

  it("DualTrackPreview.pause() invalidates playToken during pending ctx.resume() and prevents ghost playback", async () => {
    let resolveResume!: () => void;
    let resumeCalls = 0;
    const startSpy = vi.fn();
    let decodeIdx = 0;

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
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(() => {
        resumeCalls += 1;
        return new Promise<void>((resolve) => {
          resolveResume = () => {
            this.state = "running";
            resolve();
          };
        });
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 10,
          sampleRate: 48000,
          length: 480000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(480000).fill(decodeIdx % 2 === 1 ? 0.3 : 0.2),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: startSpy,
        stop: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1, 2]), new Uint8Array([3, 4]), 20);

    const playPromise = preview.play(2.5);
    expect(resumeCalls).toBe(1);
    expect(preview.isPlaying()).toBe(false);

    preview.pause();
    resolveResume();
    await playPromise;

    expect(startSpy).not.toHaveBeenCalled();
    expect(preview.isPlaying()).toBe(false);
    expect(preview.getCurrentSec()).toBe(2.5);

    await preview.play(3.0);
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(preview.isPlaying()).toBe(true);
    preview.pause();
    expect(preview.isPlaying()).toBe(false);
    expect(preview.getCurrentSec()).toBe(3.0);

    await preview.dispose();
  });

  it("DualTrackPreview bounds AudioBufferSourceNode duration and wraps A-B loop via timer backstop when rAF never fires", async () => {
    vi.useFakeTimers();

    let nextRafId = 1;
    const rafCallbacks = new Map<number, () => void>();
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn((cb: () => void) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      }),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn((id: number) => {
        rafCallbacks.delete(id);
      }),
      configurable: true,
    });

    const startCalls: Array<{ when: number; offset: number; duration?: number }> = [];
    const ctxHolder: { current: MockAudioContext | null } = { current: null };
    let decodeIdx = 0;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 10,
          sampleRate: 100,
          length: 1000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(1000).fill(decodeIdx % 2 === 1 ? 0.4 : 0.3),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when: number, offset: number, duration?: number) => {
          startCalls.push({ when, offset, duration });
        }),
        stop: vi.fn(),
      }));
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 500,
      normalize: false,
      stereoSplit: false,
    });

    preview.setPlaybackRate(2);
    preview.setLoopRange(0.2, 2.2);
    await preview.play(0.2);

    expect(startCalls.length).toBe(2);
    expect(startCalls[0].when).toBeCloseTo(0, 6);
    expect(startCalls[0].offset).toBeCloseTo(0.2, 6);
    expect(startCalls[0].duration).toBeCloseTo(1.0, 6);
    expect(startCalls[1].when).toBeCloseTo(0.15, 6);
    expect(startCalls[1].offset).toBeCloseTo(0, 6);
    expect(startCalls[1].duration).toBeCloseTo(0.85, 6);

    preview.pause();
    startCalls.length = 0;

    preview.setPlaybackRate(0.75);
    preview.setLoopRange(0.2, 2.2);
    await preview.play(0.2);

    expect(startCalls.length).toBe(2);
    expect(startCalls[0].when).toBeCloseTo(0, 6);
    expect(startCalls[0].offset).toBeCloseTo(0.2, 6);
    expect(startCalls[0].duration).toBeCloseTo(2.0 / 0.75, 6);
    expect(startCalls[1].when).toBeCloseTo(0.3 / 0.75, 6);
    expect(startCalls[1].offset).toBeCloseTo(0, 6);
    expect(startCalls[1].duration).toBeCloseTo(1.7 / 0.75, 6);

    preview.pause();
    startCalls.length = 0;
    preview.setPlaybackRate(2);

    const progressMarks: number[] = [];
    preview.setLoopRange(2, 5);
    await preview.play(2, undefined, {
      onProgress: (sec) => {
        progressMarks.push(sec);
      },
    });

    expect(startCalls.length).toBe(2);
    expect(startCalls[0].offset).toBeCloseTo(2, 6);
    expect(startCalls[0].duration).toBeCloseTo(1.5, 6);
    expect(startCalls[1].offset).toBeCloseTo(1.5, 6);
    expect(startCalls[1].duration).toBeCloseTo(1.5, 6);

    await vi.advanceTimersByTimeAsync(1499);
    expect(startCalls.length).toBe(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(startCalls.length).toBe(4);
    expect(startCalls[2].offset).toBeCloseTo(2, 6);
    expect(startCalls[2].duration).toBeCloseTo(1.5, 6);
    expect(startCalls[3].offset).toBeCloseTo(1.5, 6);
    expect(startCalls[3].duration).toBeCloseTo(1.5, 6);
    expect(progressMarks).toContain(2);

    await vi.advanceTimersByTimeAsync(1500);
    expect(startCalls.length).toBe(6);

    preview.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(startCalls.length).toBe(6);

    startCalls.length = 0;
    rafCallbacks.clear();
    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 0;
    }
    await preview.play(2);
    expect(startCalls.length).toBe(2);

    await vi.advanceTimersByTimeAsync(1000);
    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 1.5;
    }
    const activeRafIds = Array.from(rafCallbacks.keys());
    rafCallbacks.get(activeRafIds[activeRafIds.length - 1])?.();
    await Promise.resolve();
    expect(startCalls.length).toBe(4);

    await vi.advanceTimersByTimeAsync(1499);
    expect(startCalls.length).toBe(4);

    await preview.dispose();
  });

  it("PcmRecorder resets chunks and totalSamples before ScriptProcessor fallback when worklet errors after >=1 batch", async () => {
    vi.useFakeTimers();

    const makeMockStream = () =>
      createMockStream({
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      });

    let streamMock = makeMockStream();
    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => streamMock.stream),
        },
      },
      configurable: true,
    });

    const workletPostMessages: unknown[] = [];

    class ErroredAfterBatchWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          workletPostMessages.push(msg);
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const stale = new Float32Array([0.99, -0.99, 0.99, -0.99]);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: stale.buffer },
        } as MessageEvent<unknown>);
        this.onprocessorerror?.(new Event("processorerror"));
      });
      public disconnect = vi.fn();
    }

    let scriptShouldEmit = true;
    let scriptEmittedAt = false;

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
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null,
          connect: vi.fn(() => {
            if (!scriptShouldEmit) {
              return;
            }
            setTimeout(() => {
              scriptEmittedAt = true;
              const outCh = new Float32Array(4);
              node.onaudioprocess?.({
                inputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => new Float32Array([0.25, -0.25, 0.15, -0.15]),
                },
                outputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => outCh,
                },
              } as unknown as AudioProcessingEvent);
            }, 30);
          }),
          disconnect: vi.fn(),
        };
        return node;
      });
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: ErroredAfterBatchWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder1 = new PcmRecorder();
    const startPromise1 = recorder1.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    await vi.advanceTimersByTimeAsync(10);
    expect(scriptEmittedAt).toBe(false);

    await vi.advanceTimersByTimeAsync(30);
    await startPromise1;
    expect(scriptEmittedAt).toBe(true);
    expect(workletPostMessages).toContainEqual({ type: "flush" });

    const recorded = await recorder1.stop();
    expect(recorded.captureEngine).toBe("script-processor");
    expect(recorded.samples.length).toBe(4);
    expect(recorded.samples[0]).toBeCloseTo(0.25, 5);
    expect(recorded.samples[1]).toBeCloseTo(-0.25, 5);
    expect(recorded.peakLevel).toBeCloseTo(0.25, 5);

    scriptShouldEmit = false;
    streamMock = makeMockStream();
    const recorder2 = new PcmRecorder();
    const startPromise2 = recorder2.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    const rejectExpectation = expect(startPromise2).rejects.toThrow(
      "Mikrofondan ses verisi alınamadı"
    );
    await vi.advanceTimersByTimeAsync(2000);
    await rejectExpectation;
    expect(recorder2.isRecording()).toBe(false);
  });

  it("PcmRecorder.stop() skips worklet flush timeout when AudioContext is already closed", async () => {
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

    class SilentFlushWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn(),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const chunk = new Float32Array([0.3, -0.3, 0.2, -0.2]);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: chunk.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
    }

    const sharedCtx = {
      state: "running" as AudioContextState,
      sampleRate: 48000,
      currentTime: 0,
      destination: {},
      onstatechange: null as (() => void) | null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      audioWorklet: {
        addModule: vi.fn(async () => undefined),
      },
      resume: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      createMediaStreamSource: vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createGain: vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createScriptProcessor: vi.fn(),
    } as unknown as AudioContext;

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: SilentFlushWorkletNode,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    await recorder.start(
      {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
      undefined,
      sharedCtx
    );

    (sharedCtx as { state: AudioContextState }).state = "closed";

    let stopResolved = false;
    const stopPromise = recorder.stop().then((res) => {
      stopResolved = true;
      return res;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(stopResolved).toBe(true);
    const recorded = await stopPromise;
    expect(recorded.samples.length).toBe(4);
  });

  it("DualTrackPreview.play() starting at targetSec >= loopEndSec plays cleanly past loopEndSec without tick() snapping back to loopStartSec", async () => {
    let nextRafId = 1;
    const rafCallbacks = new Map<number, () => void>();
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn((cb: () => void) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      }),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn((id: number) => {
        rafCallbacks.delete(id);
      }),
      configurable: true,
    });

    const startCalls: Array<{ when: number; offset: number; duration?: number }> = [];
    const ctxHolder: { current: MockAudioContext | null } = { current: null };
    let decodeIdx = 0;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 10,
          sampleRate: 100,
          length: 1000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(1000).fill(decodeIdx % 2 === 1 ? 0.4 : 0.3),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when: number, offset: number, duration?: number) => {
          startCalls.push({ when, offset, duration });
        }),
        stop: vi.fn(),
      }));
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    });

    preview.setLoopRange(2, 5);
    const progressMarks: number[] = [];
    let endedCount = 0;

    await preview.play(6, undefined, {
      onProgress: (sec) => {
        progressMarks.push(sec);
      },
      onEnded: () => {
        endedCount += 1;
      },
    });

    expect(startCalls.length).toBe(2);
    expect(startCalls[0].offset).toBeCloseTo(6, 6);
    expect(startCalls[0].duration).toBeCloseTo(4, 6);

    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 0.5;
    }
    const firstRafId = Array.from(rafCallbacks.keys()).pop()!;
    rafCallbacks.get(firstRafId)?.();
    await Promise.resolve();

    expect(startCalls.length).toBe(2);
    expect(progressMarks).toEqual([6.5]);
    expect(preview.isPlaying()).toBe(true);
    expect(preview.getCurrentSec()).toBeCloseTo(6.5, 6);

    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 4.0;
    }
    const secondRafId = Array.from(rafCallbacks.keys()).pop()!;
    rafCallbacks.get(secondRafId)?.();
    await Promise.resolve();

    expect(startCalls.length).toBe(2);
    expect(endedCount).toBe(1);
    expect(preview.isPlaying()).toBe(false);

    startCalls.length = 0;
    progressMarks.length = 0;
    rafCallbacks.clear();
    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 0;
    }

    await preview.play(5, undefined, {
      onProgress: (sec) => {
        progressMarks.push(sec);
      },
    });
    expect(startCalls.length).toBe(2);
    expect(startCalls[0].offset).toBeCloseTo(5, 6);
    expect(startCalls[0].duration).toBeCloseTo(5, 6);

    if (ctxHolder.current) {
      ctxHolder.current.currentTime = 0.25;
    }
    const thirdRafId = Array.from(rafCallbacks.keys()).pop()!;
    rafCallbacks.get(thirdRafId)?.();
    await Promise.resolve();

    expect(startCalls.length).toBe(2);
    expect(progressMarks).toEqual([5.25]);
    expect(preview.isPlaying()).toBe(true);

    await preview.dispose();
  });

  it("DualTrackPreview rejects loop spans below MIN_LOOP_SPAN_SEC and loops any accepted span including the exact minimum", async () => {
    vi.useFakeTimers();
    const startCalls: Array<{ when: number; offset: number; duration?: number }> = [];
    let decodeIdx = 0;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 10,
          sampleRate: 100,
          length: 1000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(1000).fill(decodeIdx % 2 === 1 ? 0.4 : 0.3),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when: number, offset: number, duration?: number) => {
          startCalls.push({ when, offset, duration });
        }),
        stop: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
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

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    });

    preview.setLoopRange(1, 1.1);
    expect(preview.getLoopRange()).toEqual({ startSec: null, endSec: null });

    preview.setLoopRange(1, 1 + MIN_LOOP_SPAN_SEC - 0.01);
    expect(preview.getLoopRange()).toEqual({ startSec: null, endSec: null });

    preview.setLoopRange(1, 1 + MIN_LOOP_SPAN_SEC);
    expect(preview.getLoopRange()).toEqual({ startSec: 1, endSec: 1 + MIN_LOOP_SPAN_SEC });

    const progressMarks: number[] = [];
    await preview.play(1, undefined, {
      onProgress: (sec) => {
        progressMarks.push(sec);
      },
    });

    expect(startCalls.length).toBe(2);
    expect(startCalls[0].offset).toBeCloseTo(1, 6);
    expect(startCalls[0].duration).toBeCloseTo(MIN_LOOP_SPAN_SEC, 6);
    expect(startCalls[1].offset).toBeCloseTo(1, 6);
    expect(startCalls[1].duration).toBeCloseTo(MIN_LOOP_SPAN_SEC, 6);

    const loopMs = Math.round(MIN_LOOP_SPAN_SEC * 1000);
    await vi.advanceTimersByTimeAsync(loopMs - 1);
    expect(startCalls.length).toBe(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(startCalls.length).toBe(4);
    expect(startCalls[2].offset).toBeCloseTo(1, 6);
    expect(startCalls[2].duration).toBeCloseTo(MIN_LOOP_SPAN_SEC, 6);
    expect(startCalls[3].offset).toBeCloseTo(1, 6);
    expect(startCalls[3].duration).toBeCloseTo(MIN_LOOP_SPAN_SEC, 6);
    expect(progressMarks).toContain(1);

    await preview.dispose();
  });

  it("overlapping PcmRecorder.start() calls where stale first start() resumes do not call stop() or terminate active second recording", async () => {
    const stream1 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    const stream2 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    let micCallCount = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => (++micCallCount === 1 ? stream1.stream : stream2.stream)),
        },
      },
      configurable: true,
    });

    let resolveFirstAddModule!: () => void;
    let markFirstAddModuleEntered!: () => void;
    const firstAddModuleEntered = new Promise<void>((resolve) => {
      markFirstAddModuleEntered = resolve;
    });
    let addModuleCallCount = 0;

    class ImmediateWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          if (msg && typeof msg === "object" && (msg as { type?: string }).type === "flush") {
            this.port.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const chunk = new Float32Array([0.4, -0.4, 0.2, -0.2]);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: chunk.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
    }

    class MockWorkletAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public audioWorklet = {
        addModule: vi.fn(() => {
          addModuleCallCount += 1;
          if (addModuleCallCount === 1) {
            markFirstAddModuleEntered();
            return new Promise<void>((resolve) => {
              resolveFirstAddModule = resolve;
            });
          }
          return Promise.resolve();
        }),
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
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: ImmediateWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockWorkletAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    const stopSpy = vi.spyOn(recorder, "stop");

    const start1 = recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    await firstAddModuleEntered;
    expect(addModuleCallCount).toBe(1);

    const start2 = recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    await start2;
    expect(recorder.isRecording()).toBe(true);
    const stopCallsAfterStart2 = stopSpy.mock.calls.length;

    resolveFirstAddModule();
    await expect(start1).rejects.toThrow();

    expect(stopSpy.mock.calls.length).toBe(stopCallsAfterStart2);
    expect(recorder.isRecording()).toBe(true);
    expect(stream2.track.stop).not.toHaveBeenCalled();

    const recordedWorklet = await recorder.stop();
    expect(recordedWorklet.captureEngine).toBe("worklet");
    expect(recordedWorklet.samples.length).toBe(4);
    expect(recordedWorklet.samples[0]).toBeCloseTo(0.4, 5);

    const stream3 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    const stream4 = createMockStream({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    let scriptMicCount = 0;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => (++scriptMicCount === 1 ? stream3.stream : stream4.stream)),
        },
      },
      configurable: true,
    });

    let resolveFirstScriptResume!: () => void;
    let markFirstScriptResumeEntered!: () => void;
    const firstScriptResumeEntered = new Promise<void>((resolve) => {
      markFirstScriptResumeEntered = resolve;
    });
    let scriptResumeCount = 0;

    class MockScriptAudioContext {
      public state: AudioContextState = "suspended";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public onstatechange: (() => void) | null = null;
      public resume = vi.fn(() => {
        scriptResumeCount += 1;
        if (scriptResumeCount === 2) {
          markFirstScriptResumeEntered();
          return new Promise<void>((resolve) => {
            resolveFirstScriptResume = () => {
              this.state = "running";
              resolve();
            };
          });
        }
        return Promise.resolve();
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null,
          connect: vi.fn(() => {
            if (scriptMicCount === 2) {
              const outCh = new Float32Array(4);
              node.onaudioprocess?.({
                inputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => new Float32Array([0.35, -0.35, 0.25, -0.25]),
                },
                outputBuffer: {
                  numberOfChannels: 1,
                  getChannelData: () => outCh,
                },
              } as unknown as AudioProcessingEvent);
            }
          }),
          disconnect: vi.fn(),
        };
        return node;
      });
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockScriptAudioContext,
      configurable: true,
    });

    const scriptRecorder = new PcmRecorder();
    const scriptStopSpy = vi.spyOn(scriptRecorder, "stop");

    const scriptStart1 = scriptRecorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    await firstScriptResumeEntered;
    expect(scriptResumeCount).toBe(2);

    const scriptStart2 = scriptRecorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    await scriptStart2;
    expect(scriptRecorder.isRecording()).toBe(true);
    const scriptStopCallsAfterStart2 = scriptStopSpy.mock.calls.length;

    resolveFirstScriptResume();
    await expect(scriptStart1).rejects.toThrow();

    expect(scriptStopSpy.mock.calls.length).toBe(scriptStopCallsAfterStart2);
    expect(scriptRecorder.isRecording()).toBe(true);
    expect(stream4.track.stop).not.toHaveBeenCalled();

    const recordedScript = await scriptRecorder.stop();
    expect(recordedScript.captureEngine).toBe("script-processor");
    expect(recordedScript.samples.length).toBe(4);
    expect(recordedScript.samples[0]).toBeCloseTo(0.35, 5);
  });

  it("DualTrackPreview clamps loop bounds on syncOffsetMs update, guards internal restarts with onError, and enforces loadToken", async () => {
    let decodeCall = 0;
    let resolveSlowDecode!: (buf: AudioBuffer) => void;
    let shouldFailNextResume = false;
    const ctxHolder: { current: MockAudioContext | null } = { current: null };

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => {
        if (shouldFailNextResume) {
          throw new Error("resume failed");
        }
        this.state = "running";
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(() => {
        decodeCall += 1;
        const call = decodeCall;
        if (call === 1) {
          return new Promise<AudioBuffer>((resolve) => {
            resolveSlowDecode = resolve;
          });
        }
        return Promise.resolve({
          duration: call % 2 === 1 ? 4 : 6,
          sampleRate: 100,
          length: 400,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(400).fill(0.3),
        } as unknown as AudioBuffer);
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }));
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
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

    const stalePreview = new DualTrackPreview();
    const slowLoad = stalePreview.load(new Uint8Array([1]), new Uint8Array([2]), 20);
    await stalePreview.dispose();
    resolveSlowDecode({
      duration: 9,
      sampleRate: 100,
      length: 900,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(900).fill(0.5),
    } as unknown as AudioBuffer);
    await slowLoad;
    expect(stalePreview.getOriginalDurationSec()).toBe(0);
    expect(stalePreview.getTranslationDurationSec()).toBe(0);

    const booth = new BoothPlayback();
    decodeCall = 0;
    const slowBoothLoad = booth.load(new Uint8Array([1]));
    await booth.dispose();
    resolveSlowDecode({
      duration: 7,
      sampleRate: 100,
      length: 700,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(700).fill(0.5),
    } as unknown as AudioBuffer);
    await slowBoothLoad;
    expect(booth.getBuffer()).toBeNull();

    decodeCall = 2;
    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 4000,
      normalize: false,
      stereoSplit: false,
    });
    expect(preview.getDurationSec()).toBeCloseTo(10, 6);

    preview.setLoopRange(5, 9.5);
    expect(preview.getLoopRange()).toEqual({ startSec: 5, endSec: 9.5 });

    const errors: unknown[] = [];
    await preview.play(5, undefined, {
      onError: (err) => {
        errors.push(err);
      },
    });

    preview.updateSettings({
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    });
    expect(preview.getDurationSec()).toBeCloseTo(6, 6);
    expect(preview.getLoopRange()).toEqual({ startSec: 5, endSec: 6 });

    preview.updateSettings({
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: -2000,
      normalize: false,
      stereoSplit: false,
    });
    expect(preview.getDurationSec()).toBeCloseTo(4, 6);
    expect(preview.getLoopRange()).toEqual({ startSec: null, endSec: null });

    preview.updateSettings({
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: Number.NaN,
      normalize: false,
      stereoSplit: false,
    });
    expect(preview.getDurationSec()).toBeCloseTo(6, 6);

    await Promise.resolve();
    await Promise.resolve();
    shouldFailNextResume = true;
    if (ctxHolder.current) {
      ctxHolder.current.state = "suspended";
    }
    preview.setPlaybackRate(1.25);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors.length).toBe(1);
    expect(preview.isPlaying()).toBe(false);

    await preview.dispose();
  });

  it("BoothPlayback.prepareContext() and DualTrackPreview.play() reject with Turkish error if AudioContext.resume() stalls past 1500ms", async () => {
    vi.useFakeTimers();

    class StalledResumeContext {
      public state: AudioContextState = "suspended";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(() => new Promise<void>(() => {}));
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => ({
        duration: 5,
        sampleRate: 100,
        length: 500,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(500).fill(0.2),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }));
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: StalledResumeContext,
      configurable: true,
    });

    const booth = new BoothPlayback();
    const boothPromise = booth.prepareContext();
    const boothExpect = expect(boothPromise).rejects.toThrow(/zaman aşımı|başlatılamadı/i);
    await vi.advanceTimersByTimeAsync(1500);
    await boothExpect;
    await booth.dispose();

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20);
    const previewPromise = preview.play(0);
    const previewExpect = expect(previewPromise).rejects.toThrow(/zaman aşımı|başlatılamadı/i);
    await vi.advanceTimersByTimeAsync(1500);
    await previewExpect;
    await preview.dispose();
  });

  it("MicMonitor.start() aborts without opening a zombie mic when stop() fires during internal teardown", async () => {
    let resolveFirstClose!: () => void;
    let markFirstCloseEntered!: () => void;
    const firstCloseEntered = new Promise<void>((resolve) => {
      markFirstCloseEntered = resolve;
    });
    let closeCall = 0;

    class SlowCloseAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(() => {
        closeCall += 1;
        if (closeCall === 1) {
          markFirstCloseEntered();
          return new Promise<void>((resolve) => {
            resolveFirstClose = () => {
              this.state = "closed";
              resolve();
            };
          });
        }
        this.state = "closed";
        return Promise.resolve();
      });
      public createMediaStreamSource = vi.fn(() => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createAnalyser = vi.fn(() => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.18,
        getFloatTimeDomainData: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
    }

    const stream1 = createMockStream({});
    const stream2 = createMockStream({});
    const getUserMediaMock = vi
      .fn()
      .mockResolvedValueOnce(stream1.stream)
      .mockResolvedValueOnce(stream2.stream);

    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: getUserMediaMock } },
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: SlowCloseAudioContext,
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

    const monitor = new MicMonitor();
    await monitor.start({ echoCancellation: false, autoGainControl: false, noiseSuppression: false });
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);

    const restartPromise = monitor.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    await firstCloseEntered;
    const stopPromise = monitor.stop();

    resolveFirstClose();
    await Promise.all([restartPromise, stopPromise]);

    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
    expect(monitor.isRunning()).toBe(false);
  });

  it("PcmRecorder.stop() deduplicates concurrent stop()/dispose() calls without wiping chunks mid-flush", async () => {
    const mock = createMockStream({});
    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: vi.fn(async () => mock.stream) } },
      configurable: true,
    });

    let emitFlushTail!: () => void;
    class DeferredFlushWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          if (msg && typeof msg === "object" && (msg as { type?: string }).type === "flush") {
            emitFlushTail = () => {
              const tail = new Float32Array([0.4, 0.5]);
              this.port.onmessage?.({
                data: { type: "pcm", buffer: tail.buffer },
              } as MessageEvent<unknown>);
              this.port.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
            };
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const chunk = new Float32Array([0.1, 0.2, 0.3]);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: chunk.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => undefined) };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: DeferredFlushWorkletNode,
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

    const p1 = recorder.stop();
    const p2 = recorder.stop();
    expect(p1).toBe(p2);

    emitFlushTail();
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.samples.length).toBe(5);
    expect(res2.samples.length).toBe(5);
    expect(Array.from(res1.samples)).toEqual(Array.from(res2.samples));
    expect(res1.samples[4]).toBeCloseTo(0.5, 5);
  });

  it("MicMonitor and PcmRecorder invoke onDeviceLost on live track ended and post-startup worklet error, and clean up listeners on stop()", async () => {
    const createEventTrackStream = () => {
      const listeners = new Map<string, Set<() => void>>();
      const base = createMockStream({});
      const track = Object.assign(base.track, {
        addEventListener: vi.fn((ev: string, fn: () => void) => {
          if (!listeners.has(ev)) {
            listeners.set(ev, new Set());
          }
          listeners.get(ev)!.add(fn);
        }),
        removeEventListener: vi.fn((ev: string, fn: () => void) => {
          listeners.get(ev)?.delete(fn);
        }),
      });
      return {
        track,
        stream: {
          getAudioTracks: () => [track],
          getTracks: () => [track],
        } as unknown as MediaStream,
        fireEnded: () => {
          for (const fn of Array.from(listeners.get("ended") ?? [])) {
            fn();
          }
        },
      };
    };

    const monitorStream = createEventTrackStream();
    const recStream1 = createEventTrackStream();
    const recStream2 = createEventTrackStream();
    const getUserMediaMock = vi
      .fn()
      .mockResolvedValueOnce(monitorStream.stream)
      .mockResolvedValueOnce(recStream1.stream)
      .mockResolvedValueOnce(recStream2.stream);

    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: getUserMediaMock } },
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

    const workletHolder: { current: LiveWorkletNode | null } = { current: null };
    class LiveWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          if (msg && typeof msg === "object" && (msg as { type?: string }).type === "flush") {
            this.port.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const chunk = new Float32Array([0.2, -0.2]);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: chunk.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
      constructor() {
        workletHolder.current = this;
      }
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 48000;
      public currentTime = 0;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => undefined) };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      public createAnalyser = vi.fn(() => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.18,
        getFloatTimeDomainData: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: LiveWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const onMonitorLost = vi.fn();
    const monitor = new MicMonitor();
    await monitor.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      onDeviceLost: onMonitorLost,
    });
    monitorStream.fireEnded();
    expect(onMonitorLost).toHaveBeenCalledTimes(1);
    await monitor.stop();
    monitorStream.fireEnded();
    expect(onMonitorLost).toHaveBeenCalledTimes(1);

    const onRecTrackLost = vi.fn();
    const recorder1 = new PcmRecorder();
    await recorder1.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      onDeviceLost: onRecTrackLost,
    });
    recStream1.fireEnded();
    expect(onRecTrackLost).toHaveBeenCalledTimes(1);
    await recorder1.stop();
    recStream1.fireEnded();
    expect(onRecTrackLost).toHaveBeenCalledTimes(1);

    const onRecProcessorLost = vi.fn();
    const recorder2 = new PcmRecorder();
    await recorder2.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      onDeviceLost: onRecProcessorLost,
    });
    workletHolder.current?.onprocessorerror?.(new Event("processorerror"));
    expect(onRecProcessorLost).toHaveBeenCalledTimes(1);
    await recorder2.stop();
  });

  it("PcmRecorder caps recording at MAX_RECORDING_DURATION_SEC and trims sub-batch markSyncStart pre-roll via worklet mark-sync", async () => {
    const workletUrl = new URL("../../../public/pcm-recorder-worklet.js", import.meta.url);
    const fsSpecifier: string = "node:fs";
    const fsMod = (await import(fsSpecifier)) as {
      readFileSync: (url: URL, encoding: string) => string;
    };
    const source = fsMod.readFileSync(workletUrl, "utf8");

    let RegisteredClass: (new () => {
      port: {
        onmessage: ((ev: { data: unknown }) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      };
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    }) | null = null;

    class BaseAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: vi.fn(),
      };
    }

    const runWorklet = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      "sampleRate",
      source
    );
    runWorklet(
      BaseAudioWorkletProcessor,
      (_name: string, ctor: typeof RegisteredClass) => {
        RegisteredClass = ctor;
      },
      10
    );

    const processor = new RegisteredClass!();
    const outBuf = [new Float32Array(128)];
    const preRollA = new Float32Array(128).fill(0.11);
    const preRollB = new Float32Array(128).fill(0.22);
    const liveData = new Float32Array(128).fill(0.77);

    expect(processor.process([[preRollA]], [outBuf])).toBe(true);
    expect(processor.process([[preRollB]], [outBuf])).toBe(true);
    expect(processor.port.postMessage).not.toHaveBeenCalled();

    processor.port.onmessage?.({ data: { type: "mark-sync" } });
    expect(processor.port.postMessage).toHaveBeenCalledTimes(2);
    const firstMsg = processor.port.postMessage.mock.calls[0][0] as { type: string; buffer: ArrayBuffer };
    expect(firstMsg.type).toBe("pcm");
    expect(new Float32Array(firstMsg.buffer).length).toBe(256);
    expect(processor.port.postMessage.mock.calls[1][0]).toEqual({ type: "sync-ack" });

    expect(processor.process([[liveData]], [outBuf])).toBe(true);
    processor.port.onmessage?.({ data: { type: "flush" } });
    const postSyncMsg = processor.port.postMessage.mock.calls[2][0] as { type: string; buffer: ArrayBuffer };
    expect(postSyncMsg.type).toBe("pcm");
    const postSyncSamples = new Float32Array(postSyncMsg.buffer);
    expect(postSyncSamples.length).toBe(128);
    expect(postSyncSamples[0]).toBeCloseTo(0.77, 5);

    const mock = createMockStream({});
    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: vi.fn(async () => mock.stream) } },
      configurable: true,
    });

    const nodeHolder: { current: RealSyncWorkletNode | null } = { current: null };
    class RealSyncWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          if (msg && typeof msg === "object") {
            const type = (msg as { type?: string }).type;
            if (type === "mark-sync") {
              const partialPreRoll = new Float32Array(300).fill(0.15);
              this.port.onmessage?.({
                data: { type: "pcm", buffer: partialPreRoll.buffer },
              } as MessageEvent<unknown>);
              this.port.onmessage?.({ data: { type: "sync-ack" } } as MessageEvent<unknown>);
            } else if (type === "flush") {
              this.port.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
            }
          }
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const initial = new Float32Array(100).fill(0.05);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: initial.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
      constructor() {
        nodeHolder.current = this;
      }
    }

    class LowRateAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 1;
      public currentTime = 0;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => undefined) };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: RealSyncWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: LowRateAudioContext,
      configurable: true,
    });

    const recorder = new PcmRecorder();
    const onLimit = vi.fn();
    await recorder.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
      maxBytes: WAV_HEADER_HEADROOM_BYTES + 14400 * 2,
      onMaxDurationReached: onLimit,
    });

    const syncPos = recorder.markSyncStart();
    expect(syncPos).toBe(400);

    const liveChunk = new Float32Array(10000).fill(0.5);
    const overflowChunk = new Float32Array(10000).fill(0.6);
    nodeHolder.current?.port.onmessage?.({
      data: { type: "pcm", buffer: liveChunk.buffer },
    } as MessageEvent<unknown>);
    nodeHolder.current?.port.onmessage?.({
      data: { type: "pcm", buffer: overflowChunk.buffer },
    } as MessageEvent<unknown>);

    const recorded = await recorder.stop();
    expect(recorded.samples.length).toBe(14400 - 400);
    expect(recorded.samples[0]).toBeCloseTo(0.5, 5);
    expect(onLimit).toHaveBeenCalledTimes(1);
  });

  it("mixAndEncodeWavAsync and encodeMonoWavAsync fall back on async worker.onerror before any message and transfer detached clones safely", async () => {
    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class AsyncBootstrapErrorWorker {
      public onmessage: ((ev: MessageEvent<MixWorkerResponse>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public postMessage = vi.fn(() => {
        queueMicrotask(() => {
          this.onerror?.({ message: "Module worker load failed" } as ErrorEvent);
        });
      });
      public terminate = terminateSpy;
    }

    Object.defineProperty(globalThis, "Worker", {
      value: AsyncBootstrapErrorWorker,
      configurable: true,
    });

    const orig = new Float32Array([0.2, -0.2, 0.3, -0.3]);
    const trans = new Float32Array([0.1, -0.1, 0.25, -0.25]);
    const settings: MixSettings = {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: false,
    };

    try {
      const mixFallback = await mixAndEncodeWavAsync(orig, 48000, trans, 48000, settings);
      expect(readAscii(mixFallback.wavBytes, 0, 4)).toBe("RIFF");
      expect("wavBase64" in mixFallback).toBe(false);

      const monoFallback = await encodeMonoWavAsync(orig, 48000);
      expect(readAscii(monoFallback.wavBytes, 0, 4)).toBe("RIFF");
      expect("wavBase64" in monoFallback).toBe(false);
      expect(terminateSpy).toHaveBeenCalledTimes(2);

      let transferredDetachedCount = 0;
      let transferredReplyCount = 0;

      class ProtocolMixWorker {
        public onmessage: ((ev: MessageEvent<MixWorkerResponse>) => void) | null = null;
        public onerror: ((ev: ErrorEvent) => void) | null = null;
        public onmessageerror: (() => void) | null = null;
        public terminate = vi.fn();
        private readonly innerScope: MixWorkerScopeLike;

        constructor() {
          this.innerScope = {
            onmessage: null,
            postMessage: (resp: MixWorkerResponse, replyTransfer: Transferable[] = []) => {
              const clonedResp = structuredClone(resp, { transfer: replyTransfer });
              for (const buf of replyTransfer) {
                if (buf instanceof ArrayBuffer && buf.byteLength === 0) {
                  transferredReplyCount += 1;
                }
              }
              this.onmessage?.({ data: clonedResp } as MessageEvent<MixWorkerResponse>);
            },
          };
          attachMixWorker(this.innerScope);
        }

        public postMessage = vi.fn((req: MixWorkerRequest, transfer: Transferable[] = []) => {
          const cloned = structuredClone(req, { transfer });
          for (const buf of transfer) {
            if (buf instanceof ArrayBuffer && buf.byteLength === 0) {
              transferredDetachedCount += 1;
            }
          }
          queueMicrotask(() => {
            this.innerScope.onmessage?.({ data: cloned } as MessageEvent<MixWorkerRequest>);
          });
        });
      }

      Object.defineProperty(globalThis, "Worker", {
        value: ProtocolMixWorker,
        configurable: true,
      });

      const mixResult = await mixAndEncodeWavAsync(orig, 48000, trans, 48000, settings);
      expect(orig.buffer.byteLength).toBe(orig.length * 4);
      expect(trans.buffer.byteLength).toBe(trans.length * 4);
      expect(orig[0]).toBeCloseTo(0.2, 6);
      expect(trans[0]).toBeCloseTo(0.1, 6);
      expect(readAscii(mixResult.wavBytes, 0, 4)).toBe("RIFF");
      expect("wavBase64" in mixResult).toBe(false);

      const monoResult = await encodeMonoWavAsync(orig, 48000);
      expect(orig.buffer.byteLength).toBe(orig.length * 4);
      expect(orig[0]).toBeCloseTo(0.2, 6);
      expect(readAscii(monoResult.wavBytes, 0, 4)).toBe("RIFF");
      expect("wavBase64" in monoResult).toBe(false);
      expect(transferredDetachedCount).toBe(3);
      expect(transferredReplyCount).toBe(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("mixWorker returns ok: false error responses without transferables and async WAV encoders reject without sync fallback", async () => {
    const captured: Array<{ message: MixWorkerResponse; transfer?: Transferable[] }> = [];
    const mockScope = {
      postMessage: vi.fn((message: MixWorkerResponse, transfer?: Transferable[]) => {
        captured.push({ message, transfer });
      }),
    };

    handleMixWorkerMessage(
      {
        data: {
          id: 21,
          kind: "mix-wav",
          original: new Float32Array([0.1, -0.1]),
          originalSampleRate: 48000,
          translation: new Float32Array([0.1, -0.1]),
          translationSampleRate: 48000,
          settings: null as unknown as MixSettings,
        },
      },
      mockScope
    );
    handleMixWorkerMessage(
      {
        data: {
          id: 22,
          kind: "mono-wav",
          samples: null as unknown as Float32Array,
          sampleRate: 48000,
        },
      },
      mockScope
    );
    handleMixWorkerMessage(
      {
        data: { id: 23, kind: "unsupported" } as unknown as MixWorkerRequest,
      },
      mockScope
    );

    expect(captured).toHaveLength(3);
    expect(captured[0].message).toMatchObject({ id: 21, ok: false });
    expect(captured[0].transfer).toBeUndefined();
    expect(captured[1].message).toMatchObject({ id: 22, ok: false });
    expect(captured[1].transfer).toBeUndefined();
    expect(captured[2].message).toEqual({
      id: 23,
      ok: false,
      error: "Bilinmeyen WAV kodlama isteği türü.",
    });
    expect(captured[2].transfer).toBeUndefined();

    const originalWorker = globalThis.Worker;
    const terminateSpy = vi.fn();

    class RealHandlerErrorMixWorker {
      public onmessage: ((ev: MessageEvent<MixWorkerResponse>) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      public onmessageerror: (() => void) | null = null;
      public terminate = terminateSpy;
      private readonly innerScope: MixWorkerScopeLike;

      constructor() {
        this.innerScope = {
          onmessage: null,
          postMessage: (resp: MixWorkerResponse, replyTransfer: Transferable[] = []) => {
            const clonedResp = structuredClone(resp, { transfer: replyTransfer });
            this.onmessage?.({ data: clonedResp } as MessageEvent<MixWorkerResponse>);
          },
        };
        attachMixWorker(this.innerScope);
      }

      public postMessage = vi.fn((req: MixWorkerRequest, transfer: Transferable[] = []) => {
        const cloned = structuredClone(req, { transfer });
        queueMicrotask(() => {
          const corrupted =
            cloned.kind === "mono-wav"
              ? ({ ...cloned, samples: null as unknown as Float32Array } as MixWorkerRequest)
              : cloned;
          this.innerScope.onmessage?.({ data: corrupted } as MessageEvent<MixWorkerRequest>);
        });
      });
    }

    Object.defineProperty(globalThis, "Worker", {
      value: RealHandlerErrorMixWorker,
      configurable: true,
    });

    try {
      const samples = new Float32Array([0.2, -0.2, 0.3, -0.3]);
      await expect(
        mixAndEncodeWavAsync(samples, 48000, samples, 48000, null as unknown as MixSettings)
      ).rejects.toThrow();

      await expect(encodeMonoWavAsync(samples, 48000)).rejects.toThrow();
      expect(terminateSpy).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        value: originalWorker,
        configurable: true,
      });
    }
  });

  it("PcmRecorder preserves worklet cosine mute ramp on { type: 'pcm', buffer } frames and suppresses VU levels while muted", async () => {
    const workletUrl = new URL("../../../public/pcm-recorder-worklet.js", import.meta.url);
    const fsSpecifier: string = "node:fs";
    const fsMod = (await import(fsSpecifier)) as {
      readFileSync: (url: URL, encoding: string) => string;
    };
    const source = fsMod.readFileSync(workletUrl, "utf8");

    interface WorkletProcessorLike {
      port: {
        onmessage: ((ev: { data: unknown }) => void) | null;
        postMessage: (msg: unknown, transfer?: Transferable[]) => void;
      };
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    }

    let RegisteredClass: (new () => WorkletProcessorLike) | null = null;

    class BaseAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: () => undefined,
      };
    }

    const runWorklet = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      "sampleRate",
      source
    );
    runWorklet(
      BaseAudioWorkletProcessor,
      (_name: string, ctor: new () => WorkletProcessorLike) => {
        RegisteredClass = ctor;
      },
      10000
    );

    const mock = createMockStream({});
    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: vi.fn(async () => mock.stream) } },
      configurable: true,
    });

    const processorHolder: { current: WorkletProcessorLike | null } = { current: null };

    class BridgedWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          processorHolder.current?.port.onmessage?.({ data: msg });
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        const proc = new RegisteredClass!();
        processorHolder.current = proc;
        proc.port.postMessage = (msg: unknown, transfer: Transferable[] = []) => {
          const cloned = structuredClone(msg, { transfer });
          this.port.onmessage?.({ data: cloned } as MessageEvent<unknown>);
        };
        const out = [new Float32Array(128)];
        const live = new Float32Array(128).fill(0.8);
        for (let i = 0; i < 16; i++) {
          proc.process([[live]], [out]);
        }
      });
      public disconnect = vi.fn();
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 10000;
      public currentTime = 0;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => undefined) };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: BridgedWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const nowSpy = vi.spyOn(performance, "now");
    let fakeNow = 1000;
    nowSpy.mockImplementation(() => fakeNow);

    const vuEvents: Array<{ rms: number; peak: number; clipping: boolean }> = [];
    try {
      const recorder = new PcmRecorder();
      await recorder.start(
        {
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: false,
        },
        (lv) => vuEvents.push(lv)
      );

      vuEvents.length = 0;
      recorder.setMuted(true);
      expect(vuEvents).toEqual([{ rms: 0, peak: 0, clipping: false }]);

      const out = [new Float32Array(128)];
      const hot = new Float32Array(128).fill(0.8);
      fakeNow += 25;
      for (let i = 0; i < 16; i++) {
        processorHolder.current!.process([[hot]], [out]);
      }

      expect(vuEvents[vuEvents.length - 1]).toEqual({ rms: 0, peak: 0, clipping: false });

      recorder.setMuted(false);
      fakeNow += 25;
      processorHolder.current!.process([[hot]], [out]);

      const recorded = await recorder.stop();
      expect(recorded.samples.length).toBe(2048 + 2048 + 128);
      expect(recorded.samples[2047]).toBeCloseTo(0.8, 5);
      expect(recorded.samples[2048]).toBeGreaterThan(0.75);
      expect(recorded.samples[2048 + 24]).toBeGreaterThan(0.1);
      expect(recorded.samples[2048 + 24]).toBeLessThan(0.7);
      expect(recorded.samples[2048 + 60]).toBeCloseTo(0, 5);
      expect(recorded.samples[4095]).toBeCloseTo(0, 5);
      expect(recorded.samples[4096 + 24]).toBeGreaterThan(0.1);
      expect(recorded.samples[4096 + 127]).toBeCloseTo(0.8, 5);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("PcmRecorder.markSyncStart() ignores stale sync-ack on rapid re-sync and honors pending sync-ack during stop() flush", async () => {
    const workletUrl = new URL("../../../public/pcm-recorder-worklet.js", import.meta.url);
    const fsSpecifier: string = "node:fs";
    const fsMod = (await import(fsSpecifier)) as {
      readFileSync: (url: URL, encoding: string) => string;
    };
    const source = fsMod.readFileSync(workletUrl, "utf8");

    let RegisteredClass: (new () => {
      port: {
        onmessage: ((ev: { data: unknown }) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      };
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    }) | null = null;

    class BaseAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: vi.fn(),
      };
    }

    const runWorklet = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      "sampleRate",
      source
    );
    runWorklet(
      BaseAudioWorkletProcessor,
      (_name: string, ctor: typeof RegisteredClass) => {
        RegisteredClass = ctor;
      },
      48000
    );

    const proc = new RegisteredClass!();
    proc.port.onmessage?.({ data: { type: "mark-sync", syncId: 7 } });
    expect(proc.port.postMessage).toHaveBeenCalledWith({ type: "sync-ack", syncId: 7 });

    const mock = createMockStream({});
    Object.defineProperty(globalThis, "navigator", {
      value: { mediaDevices: { getUserMedia: vi.fn(async () => mock.stream) } },
      configurable: true,
    });

    const pendingCommands: Array<{ type: string; syncId?: number }> = [];
    let activePort: {
      onmessage: ((ev: MessageEvent<unknown>) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
    } | null = null;

    class QueuedSyncWorkletNode {
      public port = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage: vi.fn((msg: { type: string; syncId?: number }) => {
          pendingCommands.push(msg);
        }),
      };
      public onprocessorerror: ((ev: Event) => void) | null = null;
      public connect = vi.fn(() => {
        activePort = this.port;
        const startup = new Float32Array(100).fill(0.1);
        this.port.onmessage?.({
          data: { type: "pcm", buffer: startup.buffer },
        } as MessageEvent<unknown>);
      });
      public disconnect = vi.fn();
    }

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 1000;
      public currentTime = 0;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => undefined) };
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createScriptProcessor = vi.fn();
    }

    Object.defineProperty(globalThis, "AudioWorkletNode", {
      value: QueuedSyncWorkletNode,
      configurable: true,
    });
    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const recorder1 = new PcmRecorder();
    await recorder1.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });

    pendingCommands.length = 0;
    recorder1.markSyncStart();
    recorder1.markSyncStart();
    expect(pendingCommands).toHaveLength(2);
    expect(pendingCommands[0]).toMatchObject({ type: "mark-sync" });
    expect(pendingCommands[1]).toMatchObject({ type: "mark-sync" });
    const syncId1 = pendingCommands[0].syncId!;
    const syncId2 = pendingCommands[1].syncId!;
    expect(syncId2).toBeGreaterThan(syncId1);

    const tailBeforeSync1 = new Float32Array(50).fill(0.2);
    activePort!.onmessage?.({
      data: { type: "pcm", buffer: tailBeforeSync1.buffer },
    } as MessageEvent<unknown>);
    activePort!.onmessage?.({
      data: { type: "sync-ack", syncId: syncId1 },
    } as MessageEvent<unknown>);

    const betweenSync1AndSync2 = new Float32Array(80).fill(0.3);
    activePort!.onmessage?.({
      data: { type: "pcm", buffer: betweenSync1AndSync2.buffer },
    } as MessageEvent<unknown>);
    activePort!.onmessage?.({
      data: { type: "sync-ack", syncId: syncId2 },
    } as MessageEvent<unknown>);

    const postSync2 = new Float32Array(60).fill(0.75);
    activePort!.onmessage?.({
      data: { type: "pcm", buffer: postSync2.buffer },
    } as MessageEvent<unknown>);

    const stopPromise1 = recorder1.stop();
    await Promise.resolve();
    activePort!.onmessage?.({ data: { type: "flushed" } } as MessageEvent<unknown>);
    const rec1 = await stopPromise1;
    expect(rec1.samples.length).toBe(60);
    expect(rec1.samples[0]).toBeCloseTo(0.75, 5);

    const recorder2 = new PcmRecorder();
    await recorder2.start({
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    });
    pendingCommands.length = 0;
    recorder2.markSyncStart();
    const stopSyncId = pendingCommands[0].syncId!;

    const stopPromise2 = recorder2.stop();
    await Promise.resolve();

    const preSyncFlushTail = new Float32Array(70).fill(0.15);
    const postSyncFlushTail = new Float32Array(45).fill(0.65);
    activePort!.onmessage?.({
      data: { type: "pcm", buffer: preSyncFlushTail.buffer },
    } as MessageEvent<unknown>);
    activePort!.onmessage?.({
      data: { type: "sync-ack", syncId: stopSyncId },
    } as MessageEvent<unknown>);
    activePort!.onmessage?.({
      data: { type: "pcm", buffer: postSyncFlushTail.buffer },
    } as MessageEvent<unknown>);
    activePort!.onmessage?.({
      data: { type: "flushed" },
    } as MessageEvent<unknown>);

    const rec2 = await stopPromise2;
    expect(rec2.samples.length).toBe(45);
    expect(rec2.samples[0]).toBeCloseTo(0.65, 5);
    expect(rec2.samples[44]).toBeCloseTo(0.65, 5);
  });

  it("DualTrackPreview.play() clamps or clears stale loop bounds when settings.syncOffsetMs shrinks duration and preserves targetSec across resume failures", async () => {
    let decodeIdx = 0;
    let resumeBehavior: "resolve" | "reject" | "pending" = "resolve";
    const pendingResumeHolder: { resolve: (() => void) | null } = { resolve: null };
    const startedSlices: Array<{ offset: number; duration?: number }> = [];
    const ctxHolder: { current: MockAudioContext | null } = { current: null };

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(() => {
        if (resumeBehavior === "reject") {
          return Promise.reject(new Error("Audio device resume rejected"));
        }
        if (resumeBehavior === "pending") {
          return new Promise<void>((resolve) => {
            pendingResumeHolder.resolve = () => {
              this.state = "running";
              resolve();
            };
          });
        }
        this.state = "running";
        return Promise.resolve();
      });
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        const dur = decodeIdx % 2 === 1 ? 4 : 6;
        return {
          duration: dur,
          sampleRate: 100,
          length: dur * 100,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(dur * 100).fill(0.3),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((_when: number, offset: number, duration?: number) => {
          startedSlices.push({ offset, duration });
        }),
        stop: vi.fn(),
      }));
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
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

    const baseSettings: MixSettings = {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 4000,
      normalize: false,
      stereoSplit: false,
    };

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20, baseSettings);
    expect(preview.getDurationSec()).toBeCloseTo(10, 6);

    preview.setLoopRange(5, 9.5);
    expect(preview.getLoopRange()).toEqual({ startSec: 5, endSec: 9.5 });

    await preview.play(0, { ...baseSettings, syncOffsetMs: 0 });
    expect(preview.getDurationSec()).toBeCloseTo(6, 6);
    expect(preview.getLoopRange()).toEqual({ startSec: 5, endSec: 6 });
    expect(startedSlices[1].duration).toBeCloseTo(6, 6);
    preview.pause();

    preview.updateSettings(baseSettings);
    preview.setLoopRange(7, 9.5);
    expect(preview.getLoopRange()).toEqual({ startSec: 7, endSec: 9.5 });

    startedSlices.length = 0;
    await preview.play(0, { ...baseSettings, syncOffsetMs: -2000 });
    expect(preview.getDurationSec()).toBeCloseTo(4, 6);
    expect(preview.getLoopRange()).toEqual({ startSec: null, endSec: null });
    expect(startedSlices[0].duration).toBeCloseTo(4, 6);
    preview.stop();
    expect(preview.getCurrentSec()).toBe(0);

    ctxHolder.current!.state = "suspended";
    resumeBehavior = "reject";
    await expect(preview.play(3.25)).rejects.toThrow("Audio device resume rejected");
    expect(preview.isPlaying()).toBe(false);
    expect(preview.getCurrentSec()).toBeCloseTo(3.25, 6);

    resumeBehavior = "pending";
    const stoppedDuringResume = preview.play(2.75);
    expect(preview.getCurrentSec()).toBeCloseTo(2.75, 6);
    preview.stop();
    pendingResumeHolder.resolve?.();
    await stoppedDuringResume;
    expect(preview.getCurrentSec()).toBe(0);

    await preview.dispose();
  });

  it("DualTrackPreview settles non-looping playback via endTimerId when requestAnimationFrame is paused and reschedules on clock drift", async () => {
    vi.useFakeTimers();

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn(() => 1),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: vi.fn(),
      configurable: true,
    });

    const createdSources: Array<{ onended: (() => void) | null; disconnect: ReturnType<typeof vi.fn> }> = [];
    const ctxHolder: { current: MockAudioContext | null } = { current: null };
    let decodeIdx = 0;

    class MockAudioContext {
      public state: AudioContextState = "running";
      public sampleRate = 100;
      public currentTime = 0;
      public destination = {};
      public resume = vi.fn(async () => undefined);
      public close = vi.fn(async () => {
        this.state = "closed";
      });
      public decodeAudioData = vi.fn(async () => {
        decodeIdx += 1;
        return {
          duration: 4,
          sampleRate: 100,
          length: 400,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(400).fill(decodeIdx % 2 === 1 ? 0.4 : 0.3),
        };
      });
      public createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createStereoPanner = vi.fn(() => ({
        pan: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      public createBufferSource = vi.fn(() => {
        const src = {
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        createdSources.push(src);
        return src;
      });
      constructor() {
        ctxHolder.current = this;
      }
    }

    Object.defineProperty(globalThis, "AudioContext", {
      value: MockAudioContext,
      configurable: true,
    });

    const preview = new DualTrackPreview();
    await preview.load(new Uint8Array([1]), new Uint8Array([2]), 20);

    let endedCount = 0;
    const progressMarks: number[] = [];
    await preview.play(1, undefined, {
      onProgress: (sec) => progressMarks.push(sec),
      onEnded: () => {
        endedCount += 1;
      },
    });
    expect(preview.isPlaying()).toBe(true);

    ctxHolder.current!.currentTime = 2.5;
    await vi.advanceTimersByTimeAsync(3030);
    expect(endedCount).toBe(0);
    expect(preview.isPlaying()).toBe(true);

    ctxHolder.current!.currentTime = 3.0;
    await vi.advanceTimersByTimeAsync(530);
    expect(endedCount).toBe(1);
    expect(preview.isPlaying()).toBe(false);
    expect(preview.getCurrentSec()).toBe(0);
    expect(progressMarks[progressMarks.length - 1]).toBeCloseTo(4, 6);
    expect(createdSources[0].disconnect).toHaveBeenCalled();
    expect(createdSources[1].disconnect).toHaveBeenCalled();

    createdSources.length = 0;
    ctxHolder.current!.currentTime = 10;
    await preview.play(0, undefined, {
      onEnded: () => {
        endedCount += 1;
      },
    });
    expect(createdSources).toHaveLength(2);
    ctxHolder.current!.currentTime = 13.998;
    createdSources[0].onended?.();
    createdSources[1].onended?.();

    await vi.advanceTimersByTimeAsync(4030);
    expect(endedCount).toBe(2);
    expect(preview.isPlaying()).toBe(false);
    expect(preview.getCurrentSec()).toBe(0);

    await preview.dispose();
  });

  it("BoothPlayback.prepareContext() stops active playback before closing owned context or swapping external contexts", async () => {
    const events: string[] = [];
    const cancelRafSpy = vi.fn(() => {
      events.push("cancelRaf");
    });

    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: vi.fn(() => 77),
      configurable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: cancelRafSpy,
      configurable: true,
    });

    const makeMockCtx = (tag: string) => {
      const ctx = {
        state: "running" as AudioContextState,
        sampleRate: 48000,
        currentTime: 0,
        destination: {},
        resume: vi.fn(async () => {
          ctx.state = "running";
        }),
        close: vi.fn(async () => {
          events.push(`close:${tag}`);
          ctx.state = "closed";
        }),
        decodeAudioData: vi.fn(async () => ({
          duration: 8,
          sampleRate: 48000,
          length: 384000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(384000),
        })),
        createGain: vi.fn(() => ({
          gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(() => {
            events.push(`gainDisconnect:${tag}`);
          }),
        })),
        createBufferSource: vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(() => {
            events.push(`srcDisconnect:${tag}`);
          }),
          start: vi.fn(),
          stop: vi.fn(() => {
            events.push(`srcStop:${tag}`);
          }),
        })),
      };
      return ctx;
    };

    const ownedCtx = makeMockCtx("owned");
    const extCtx1 = makeMockCtx("ext1");
    const extCtx2 = makeMockCtx("ext2");

    Object.defineProperty(globalThis, "AudioContext", {
      value: vi.fn(() => ownedCtx),
      configurable: true,
    });

    const booth = new BoothPlayback();
    await booth.load(new Uint8Array([1, 2, 3]));
    await booth.play(1);
    expect(booth.isPlaying()).toBe(true);

    events.length = 0;
    const swapped1 = await booth.prepareContext(extCtx1 as unknown as AudioContext);
    expect(swapped1).toBe(extCtx1);
    expect(booth.getAudioContext()).toBe(extCtx1);
    expect(booth.isPlaying()).toBe(false);
    expect(events).toEqual([
      "cancelRaf",
      "srcStop:owned",
      "srcDisconnect:owned",
      "gainDisconnect:owned",
      "close:owned",
    ]);

    await booth.play(1);
    expect(booth.isPlaying()).toBe(true);

    events.length = 0;
    const swapped2 = await booth.prepareContext(extCtx2 as unknown as AudioContext);
    expect(swapped2).toBe(extCtx2);
    expect(booth.getAudioContext()).toBe(extCtx2);
    expect(booth.isPlaying()).toBe(false);
    expect(events).toEqual([
      "cancelRaf",
      "srcStop:ext1",
      "srcDisconnect:ext1",
      "gainDisconnect:ext1",
    ]);
    expect(extCtx1.close).not.toHaveBeenCalled();

    await booth.dispose();
    expect(extCtx2.close).not.toHaveBeenCalled();
  });
});

describe("tauriApi runtime validators and speech catalog", () => {
  it("validates ArrayBuffer, AppSettings, SessionMetadata, and TtsResult shapes strictly", () => {
    const ab = new ArrayBuffer(8);
    expect(assertArrayBuffer(ab)).toBe(ab);
    expect(assertArrayBuffer(new Uint8Array([1, 2, 3])).byteLength).toBe(3);
    expect(() => assertArrayBuffer("not-a-buffer")).toThrow();

    expect(() => assertAppSettings(null)).toThrow();
    expect(
      assertAppSettings({
        defaultGeminiModel: "gemini-lite",
        defaultOriginalGain: 0.3,
        defaultTranslationGain: 0.8,
        onboardingCompleted: true,
      }).onboardingCompleted
    ).toBe(true);

    expect(() => assertSessionMetadata({ id: "only-id" })).toThrow();
    expect(
      assertSessionMetadata({
        id: "s1",
        sourceTitle: "Title",
        originalAudioPath: "a.wav",
        cleanAudioPath: "b.wav",
        mixAudioPath: "c.wav",
        durationSec: 12,
      }).id
    ).toBe("s1");

    expect(() => assertTtsResult({ cacheKey: "k" })).toThrow();
    expect(
      assertTtsResult({
        cacheKey: "k1",
        audioPath: "tts.wav",
        engineUsed: "edge",
        chunks: [],
      }).cacheKey
    ).toBe("k1");
  });

  it("exposes consistent Turkish kelime/dk speed labels and realistic 3-5 min conference speeches", () => {
    for (const preset of SPEED_PRESETS) {
      expect(preset.wpmLabel).toContain("kelime/dk");
    }
    expect(SAMPLE_SPEECHES.length).toBeGreaterThanOrEqual(4);
    expect(SAMPLE_SPEECHES.some((s) => s.language === "en-tr")).toBe(true);
    expect(SAMPLE_SPEECHES.some((s) => s.language === "tr-en")).toBe(true);
    for (const speech of SAMPLE_SPEECHES) {
      const wordCount = speech.text.trim().split(/\s+/).length;
      expect(wordCount).toBeGreaterThanOrEqual(300);
    }
  });

  it("wires pickSourceFile, pickExternalAudioFile, and pickDirectory to Rust-mediated Tauri commands", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "pick_source_file") return "C:\\docs\\speech.txt";
      if (cmd === "pick_external_audio_file") return "C:\\audio\\speech.mp3";
      if (cmd === "pick_output_directory") return "C:\\output";
      return null;
    });

    const originalWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      value: {
        __TAURI_INTERNALS__: {
          invoke: invokeMock,
        },
      },
      configurable: true,
    });

    try {
      await expect(pickSourceFile()).resolves.toBe("C:\\docs\\speech.txt");
      await expect(pickExternalAudioFile()).resolves.toBe("C:\\audio\\speech.mp3");
      await expect(pickDirectory()).resolves.toBe("C:\\output");
      expect(invokeMock).toHaveBeenNthCalledWith(1, "pick_source_file", {}, undefined);
      expect(invokeMock).toHaveBeenNthCalledWith(2, "pick_external_audio_file", {}, undefined);
      expect(invokeMock).toHaveBeenNthCalledWith(3, "pick_output_directory", {}, undefined);
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
      });
    }
  });

  it("wraps raw string rejections from Tauri invoke into Error instances preserving the message", async () => {
    const invokeMock = vi.fn(async () => {
      throw "Test Rust hatası";
    });

    const originalWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      value: {
        __TAURI_INTERNALS__: {
          invoke: invokeMock,
        },
      },
      configurable: true,
    });

    try {
      let caught: unknown;
      try {
        await pickSourceFile();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe("Test Rust hatası");
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
      });
    }
  });
});

describe("Recording cap aligned with MAX_SESSION_AUDIO_BYTES & zero-copy worker payloads", () => {
  it("computes safe recording sample and duration caps strictly below 150 MB WAV limit across sample rates", () => {
    expect(MAX_SESSION_AUDIO_BYTES).toBe(150 * 1024 * 1024);
    expect(MAX_RECORDING_DURATION_SEC).toBe(computeMaxRecordingDurationSec(48000));
    expect(MAX_RECORDING_DURATION_SEC).toBeGreaterThan(1600);
    expect(MAX_RECORDING_DURATION_SEC).toBeLessThan(1700);

    for (const rate of [24000, 44100, 48000, 96000]) {
      const maxSamples = computeMaxRecordingSamples(
        rate,
        RECORDING_CHANNELS,
        RECORDING_BITS_PER_SAMPLE,
        MAX_SESSION_AUDIO_BYTES,
        WAV_HEADER_HEADROOM_BYTES
      );
      const maxDurationSec = computeMaxRecordingDurationSec(rate);
      const wavByteLength = 44 + maxSamples * RECORDING_CHANNELS * (RECORDING_BITS_PER_SAMPLE / 8);

      expect(maxSamples).toBeGreaterThan(0);
      expect(maxDurationSec).toBe(Math.floor(maxSamples / rate));
      expect(wavByteLength).toBeLessThanOrEqual(MAX_SESSION_AUDIO_BYTES);
    }

    expect(computeMaxRecordingSamples(0)).toBe(0);
    expect(computeMaxRecordingDurationSec(Number.NaN)).toBe(0);
  });

  it("PcmRecorder auto-stops cleanly before exceeding maxBytes, invokes onMaxDurationReached, and preserves captured audio for stop()", async () => {
    const sampleRate = 48000;
    const customMaxBytes = WAV_HEADER_HEADROOM_BYTES + 200; // 100 samples of 16-bit mono PCM
    const expectedMaxSamples = computeMaxRecordingSamples(
      sampleRate,
      RECORDING_CHANNELS,
      RECORDING_BITS_PER_SAMPLE,
      customMaxBytes,
      WAV_HEADER_HEADROOM_BYTES
    );
    expect(expectedMaxSamples).toBe(100);

    const recorder = new PcmRecorder();
    const limitReachedSpy = vi.fn();

    const internal = recorder as unknown as {
      sampleRate: number;
      captureState: "idle" | "recording" | "flushing";
      maxAudioBytes: number;
      onMaxDurationReached: typeof limitReachedSpy | null;
      handleChunk: (chunk: Float32Array, muteHandled?: boolean) => void;
    };
    internal.sampleRate = sampleRate;
    internal.captureState = "recording";
    internal.maxAudioBytes = customMaxBytes;
    internal.onMaxDurationReached = limitReachedSpy;

    // Push 60 samples (under cap)
    internal.handleChunk(new Float32Array(60).fill(0.25), true);
    expect(recorder.isRecording()).toBe(true);
    expect(limitReachedSpy).not.toHaveBeenCalled();

    // Push 80 more samples -> should trim to 40 (total 100) and trigger clean auto-stop
    internal.handleChunk(new Float32Array(80).fill(0.5), true);
    await Promise.resolve();

    expect(recorder.isRecording()).toBe(false);
    expect(limitReachedSpy).toHaveBeenCalledTimes(1);
    expect(limitReachedSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        maxBytes: customMaxBytes,
        sampleRate,
      })
    );

    // Subsequent stop() returns the exact auto-stopped audio capped at expectedMaxSamples
    const audio = await recorder.stop();
    expect(audio.samples.length).toBe(expectedMaxSamples);
    const wavBytes = encodeMonoWav(audio.samples, sampleRate);
    expect(wavBytes.byteLength).toBeLessThanOrEqual(customMaxBytes);
  });

  it("handleMixWorkerMessage transfers single ArrayBuffer with no base64 string for mix-wav and mono-wav", () => {
    const posted: Array<{ message: MixWorkerResponse; transfer?: Transferable[] }> = [];
    const scope = {
      postMessage: vi.fn((message: MixWorkerResponse, transfer?: Transferable[]) => {
        posted.push({ message, transfer });
      }),
    };

    const samples = new Float32Array([0.1, -0.2, 0.3, -0.4]);
    handleMixWorkerMessage(
      { data: { id: 1, kind: "mono-wav", samples, sampleRate: 48000 } },
      scope
    );
    handleMixWorkerMessage(
      {
        data: {
          id: 2,
          kind: "mix-wav",
          original: samples,
          originalSampleRate: 48000,
          translation: samples,
          translationSampleRate: 48000,
          settings: {
            originalGain: 0.5,
            translationGain: 0.8,
            syncOffsetMs: 0,
            normalize: false,
            stereoSplit: false,
          },
        },
      },
      scope
    );

    expect(posted).toHaveLength(2);
    for (const entry of posted) {
      expect(entry.message.ok).toBe(true);
      expect("wavBase64" in entry.message).toBe(false);
      if (entry.message.ok) {
        expect(entry.message.wavBytes).toBeInstanceOf(Uint8Array);
        expect(entry.transfer).toEqual([entry.message.wavBytes.buffer]);
      }
    }
  });

  it("assertWavWithinSessionLimit passes mono WAV under cap and rejects stereo-split WAV that doubles past cap", () => {
    const rate = 1000;
    const samples = new Float32Array(1000).fill(0.25);
    const monoWav = encodeMonoWav(samples, rate); // 44 + 2000 = 2044 bytes
    const stereoMix = mixTracksOffline(samples, rate, samples, rate, {
      originalGain: 0.5,
      translationGain: 0.8,
      syncOffsetMs: 0,
      normalize: false,
      stereoSplit: true,
    }); // 44 + 4000 = 4044 bytes

    const capBytes = 3000;
    expect(() => assertWavWithinSessionLimit(monoWav, capBytes)).not.toThrow();
    expect(() => assertWavWithinSessionLimit(stereoMix.wavBytes, capBytes)).toThrow(/MP3/i);
  });
});
