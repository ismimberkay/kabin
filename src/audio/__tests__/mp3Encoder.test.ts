import { describe, expect, it } from "vitest";
import type { MixSettings } from "../../types/app";
import { mixTracksOffline } from "../mixer";
import { encodeMixToMp3, encodeMonoMp3, encodeStereoMp3 } from "../mp3Encoder";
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
});
