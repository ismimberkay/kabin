import type { MixSettings } from "../types/app";
import { computeRms, extractWaveformPeaks } from "./mixer";

const NORMALIZE_TARGET_RMS = 0.14;
const MAX_NORMALIZE_GAIN = 6.0;
const SILENCE_RMS_EPSILON = 1e-8;

export interface BoothPlaybackCallbacks {
  onProgress?: (currentSec: number, durationSec: number) => void;
  onEnded?: () => void;
}

export interface DualTrackLoadResult {
  originalBuffer: AudioBuffer;
  translationBuffer: AudioBuffer;
  originalMono: Float32Array;
  translationMono: Float32Array;
  originalPeaks: number[];
  translationPeaks: number[];
  durationSec: number;
}

export interface DualTrackCallbacks {
  onProgress?: (currentSec: number, durationSec: number) => void;
  onEnded?: () => void;
}

function computeNormalizeFactor(samples: Float32Array): number {
  const rms = computeRms(samples);
  if (rms <= SILENCE_RMS_EPSILON) {
    return 1;
  }
  return Math.min(MAX_NORMALIZE_GAIN, NORMALIZE_TARGET_RMS / rms);
}

export async function decodeAudioBytes(bytes: Uint8Array): Promise<AudioBuffer> {
  const audioContext = new AudioContext();
  try {
    const copy = bytes.slice().buffer;
    return await audioContext.decodeAudioData(copy);
  } finally {
    if (audioContext.state !== "closed") {
      await audioContext.close().catch(() => undefined);
    }
  }
}

export function audioBufferToMono(buffer: AudioBuffer): Float32Array {
  const channels = buffer.numberOfChannels;
  const length = buffer.length;

  if (channels === 0 || length === 0) {
    return new Float32Array(0);
  }

  if (channels === 1) {
    return new Float32Array(buffer.getChannelData(0));
  }

  const mono = new Float32Array(length);
  const scale = 1 / channels;

  for (let ch = 0; ch < channels; ch++) {
    const channelData = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += channelData[i] * scale;
    }
  }

  return mono;
}

export class BoothPlayback {
  private audioContext: AudioContext | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private rafId: number | null = null;
  private playing = false;
  private stoppedManually = false;
  private endedFired = false;
  private playToken = 0;
  private startedAtCtxTime = 0;
  private startOffsetSec = 0;
  private playbackRate = 1;

  public async load(bytes: Uint8Array): Promise<AudioBuffer> {
    this.stop();
    const buffer = await decodeAudioBytes(bytes);
    this.audioBuffer = buffer;
    return buffer;
  }

  public getBuffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  public getDurationSec(): number {
    return this.audioBuffer ? this.audioBuffer.duration : 0;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public async play(
    playbackRate = 1,
    callbacks?: BoothPlaybackCallbacks,
    startOffsetSec = 0
  ): Promise<void> {
    if (!this.audioBuffer) {
      throw new Error("No audio buffer loaded in BoothPlayback.");
    }

    this.stop();

    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
    }

    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }

    const ctx = this.audioContext;
    const buffer = this.audioBuffer;
    const duration = buffer.duration;
    const clampedRate = Math.max(0.25, Math.min(4, Number.isFinite(playbackRate) ? playbackRate : 1));
    const clampedOffset = Math.max(0, Math.min(duration, startOffsetSec));

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = clampedRate;
    source.connect(ctx.destination);

    const token = ++this.playToken;
    this.sourceNode = source;
    this.playing = true;
    this.stoppedManually = false;
    this.endedFired = false;
    this.startedAtCtxTime = ctx.currentTime;
    this.startOffsetSec = clampedOffset;
    this.playbackRate = clampedRate;

    source.onended = (): void => {
      if (token !== this.playToken || this.stoppedManually || this.endedFired) {
        return;
      }

      this.endedFired = true;
      this.playing = false;

      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }

      callbacks?.onProgress?.(duration, duration);
      callbacks?.onEnded?.();
    };

    source.start(0, clampedOffset);

    const tick = (): void => {
      if (!this.playing || token !== this.playToken || !this.audioContext) {
        return;
      }

      const elapsed = (this.audioContext.currentTime - this.startedAtCtxTime) * this.playbackRate;
      const currentSec = Math.max(0, Math.min(duration, this.startOffsetSec + elapsed));
      callbacks?.onProgress?.(currentSec, duration);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    this.playToken += 1;
    this.stoppedManually = true;
    this.playing = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.sourceNode) {
      const source = this.sourceNode;
      this.sourceNode = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
      }
      try {
        source.disconnect();
      } catch {
      }
    }
  }

  public async dispose(): Promise<void> {
    this.stop();
    this.audioBuffer = null;

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}

export class DualTrackPreview {
  private audioContext: AudioContext | null = null;
  private originalBuffer: AudioBuffer | null = null;
  private translationBuffer: AudioBuffer | null = null;
  private originalMono: Float32Array = new Float32Array(0);
  private translationMono: Float32Array = new Float32Array(0);
  private originalPeaks: number[] = [];
  private translationPeaks: number[] = [];
  private originalNormFactor = 1;
  private translationNormFactor = 1;

  private originalSource: AudioBufferSourceNode | null = null;
  private translationSource: AudioBufferSourceNode | null = null;
  private originalGainNode: GainNode | null = null;
  private translationGainNode: GainNode | null = null;
  private originalPannerNode: StereoPannerNode | null = null;
  private translationPannerNode: StereoPannerNode | null = null;

  private settings: MixSettings = {
    originalGain: 0.3,
    translationGain: 0.8,
    syncOffsetMs: 0,
    normalize: false,
    stereoSplit: false,
  };

  private callbacks: DualTrackCallbacks | undefined;
  private rafId: number | null = null;
  private playing = false;
  private playToken = 0;
  private startedAtCtxTime = 0;
  private startFromSec = 0;
  private pausedAtSec = 0;

  public async load(
    originalBytes: Uint8Array,
    translationBytes: Uint8Array,
    peakBuckets = 120,
    initialSettings?: MixSettings
  ): Promise<DualTrackLoadResult> {
    this.stop();

    if (initialSettings) {
      this.settings = { ...initialSettings };
    }

    const [originalBuffer, translationBuffer] = await Promise.all([
      decodeAudioBytes(originalBytes),
      decodeAudioBytes(translationBytes),
    ]);

    const originalMono = audioBufferToMono(originalBuffer);
    const translationMono = audioBufferToMono(translationBuffer);
    const originalPeaks = extractWaveformPeaks(originalMono, peakBuckets);
    const translationPeaks = extractWaveformPeaks(translationMono, peakBuckets);

    this.originalBuffer = originalBuffer;
    this.translationBuffer = translationBuffer;
    this.originalMono = originalMono;
    this.translationMono = translationMono;
    this.originalPeaks = originalPeaks;
    this.translationPeaks = translationPeaks;
    this.originalNormFactor = computeNormalizeFactor(originalMono);
    this.translationNormFactor = computeNormalizeFactor(translationMono);
    this.pausedAtSec = 0;

    return {
      originalBuffer,
      translationBuffer,
      originalMono,
      translationMono,
      originalPeaks,
      translationPeaks,
      durationSec: this.getDurationSec(),
    };
  }

  public getDurationSec(): number {
    const origDur = this.originalBuffer ? this.originalBuffer.duration : 0;
    const transDur = this.translationBuffer ? this.translationBuffer.duration : 0;
    const offsetSec = this.settings.syncOffsetMs / 1000;
    const transEnd = Math.max(0, transDur + offsetSec);
    return Math.max(origDur, transEnd);
  }

  public getCurrentSec(): number {
    const duration = this.getDurationSec();
    if (!this.playing || !this.audioContext) {
      return Math.max(0, Math.min(duration, this.pausedAtSec));
    }

    const elapsed = this.audioContext.currentTime - this.startedAtCtxTime;
    return Math.max(0, Math.min(duration, this.startFromSec + elapsed));
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public getOriginalPeaks(): number[] {
    return this.originalPeaks;
  }

  public getTranslationPeaks(): number[] {
    return this.translationPeaks;
  }

  public getOriginalMono(): Float32Array {
    return this.originalMono;
  }

  public getTranslationMono(): Float32Array {
    return this.translationMono;
  }

  public getOriginalSampleRate(): number {
    return this.originalBuffer ? this.originalBuffer.sampleRate : 48000;
  }

  public getTranslationSampleRate(): number {
    return this.translationBuffer ? this.translationBuffer.sampleRate : 48000;
  }

  public async play(
    fromSec?: number,
    settings?: MixSettings,
    callbacks?: DualTrackCallbacks
  ): Promise<void> {
    if (!this.originalBuffer && !this.translationBuffer) {
      throw new Error("No audio buffers loaded in DualTrackPreview.");
    }

    if (settings) {
      this.settings = { ...settings };
    }

    if (callbacks) {
      this.callbacks = callbacks;
    }

    const duration = this.getDurationSec();
    const targetSec = Math.max(0, Math.min(duration, fromSec ?? this.pausedAtSec));

    this.teardownPlayback();
    const token = ++this.playToken;

    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
    }

    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }

    if (token !== this.playToken || !this.audioContext || this.audioContext.state === "closed") {
      return;
    }

    const ctx = this.audioContext;
    const now = ctx.currentTime;

    const origGain = ctx.createGain();
    const origPanner = ctx.createStereoPanner();
    const transGain = ctx.createGain();
    const transPanner = ctx.createStereoPanner();

    origGain.connect(origPanner);
    origPanner.connect(ctx.destination);
    transGain.connect(transPanner);
    transPanner.connect(ctx.destination);

    this.originalGainNode = origGain;
    this.originalPannerNode = origPanner;
    this.translationGainNode = transGain;
    this.translationPannerNode = transPanner;

    this.applyNodesImmediate();

    if (this.originalBuffer && targetSec < this.originalBuffer.duration) {
      const origSource = ctx.createBufferSource();
      origSource.buffer = this.originalBuffer;
      origSource.connect(origGain);
      origSource.start(now, targetSec);
      this.originalSource = origSource;
    }

    if (this.translationBuffer) {
      const offsetSec = this.settings.syncOffsetMs / 1000;
      const transOffset = targetSec - offsetSec;

      if (transOffset >= 0) {
        if (transOffset < this.translationBuffer.duration) {
          const transSource = ctx.createBufferSource();
          transSource.buffer = this.translationBuffer;
          transSource.connect(transGain);
          transSource.start(now, transOffset);
          this.translationSource = transSource;
        }
      } else {
        const delaySec = -transOffset;
        const transSource = ctx.createBufferSource();
        transSource.buffer = this.translationBuffer;
        transSource.connect(transGain);
        transSource.start(now + delaySec, 0);
        this.translationSource = transSource;
      }
    }

    this.playing = true;
    this.startedAtCtxTime = now;
    this.startFromSec = targetSec;
    this.pausedAtSec = targetSec;

    const tick = (): void => {
      if (!this.playing || token !== this.playToken || !this.audioContext) {
        return;
      }

      const totalDuration = this.getDurationSec();
      const currentSec = Math.max(
        0,
        Math.min(totalDuration, this.startFromSec + (this.audioContext.currentTime - this.startedAtCtxTime))
      );

      this.callbacks?.onProgress?.(currentSec, totalDuration);

      if (currentSec >= totalDuration) {
        this.pausedAtSec = 0;
        this.teardownPlayback();
        this.callbacks?.onEnded?.();
        return;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public updateSettings(settings: MixSettings): void {
    const prevSyncOffsetMs = this.settings.syncOffsetMs;
    this.settings = { ...settings };

    if (!this.playing || !this.audioContext) {
      return;
    }

    if (settings.syncOffsetMs !== prevSyncOffsetMs) {
      const current = this.getCurrentSec();
      void this.play(current, this.settings, this.callbacks);
      return;
    }

    const now = this.audioContext.currentTime;
    const origTargetGain =
      this.settings.originalGain * (this.settings.normalize ? this.originalNormFactor : 1);
    const transTargetGain =
      this.settings.translationGain * (this.settings.normalize ? this.translationNormFactor : 1);
    const origPan = this.settings.stereoSplit ? -0.45 : 0;
    const transPan = this.settings.stereoSplit ? 0.25 : 0;

    this.originalGainNode?.gain.setTargetAtTime(origTargetGain, now, 0.015);
    this.translationGainNode?.gain.setTargetAtTime(transTargetGain, now, 0.015);
    this.originalPannerNode?.pan.setTargetAtTime(origPan, now, 0.015);
    this.translationPannerNode?.pan.setTargetAtTime(transPan, now, 0.015);
  }

  public pause(): void {
    if (!this.playing) {
      return;
    }

    this.pausedAtSec = this.getCurrentSec();
    this.teardownPlayback();
  }

  public stop(): void {
    this.pausedAtSec = 0;
    this.teardownPlayback();
  }

  public async dispose(): Promise<void> {
    this.stop();
    this.originalBuffer = null;
    this.translationBuffer = null;
    this.originalMono = new Float32Array(0);
    this.translationMono = new Float32Array(0);
    this.originalPeaks = [];
    this.translationPeaks = [];
    this.callbacks = undefined;

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }
  }

  private applyNodesImmediate(): void {
    const origTargetGain =
      this.settings.originalGain * (this.settings.normalize ? this.originalNormFactor : 1);
    const transTargetGain =
      this.settings.translationGain * (this.settings.normalize ? this.translationNormFactor : 1);
    const origPan = this.settings.stereoSplit ? -0.45 : 0;
    const transPan = this.settings.stereoSplit ? 0.25 : 0;

    if (this.originalGainNode) {
      this.originalGainNode.gain.value = origTargetGain;
    }
    if (this.translationGainNode) {
      this.translationGainNode.gain.value = transTargetGain;
    }
    if (this.originalPannerNode) {
      this.originalPannerNode.pan.value = origPan;
    }
    if (this.translationPannerNode) {
      this.translationPannerNode.pan.value = transPan;
    }
  }

  private teardownPlayback(): void {
    this.playToken += 1;
    this.playing = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.originalSource) {
      const src = this.originalSource;
      this.originalSource = null;
      try {
        src.stop();
      } catch {
      }
      try {
        src.disconnect();
      } catch {
      }
    }

    if (this.translationSource) {
      const src = this.translationSource;
      this.translationSource = null;
      try {
        src.stop();
      } catch {
      }
      try {
        src.disconnect();
      } catch {
      }
    }

    const nodes: Array<AudioNode | null> = [
      this.originalGainNode,
      this.translationGainNode,
      this.originalPannerNode,
      this.translationPannerNode,
    ];

    for (const node of nodes) {
      if (node) {
        try {
          node.disconnect();
        } catch {
        }
      }
    }

    this.originalGainNode = null;
    this.translationGainNode = null;
    this.originalPannerNode = null;
    this.translationPannerNode = null;
  }
}
