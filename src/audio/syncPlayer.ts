import type { MixSettings } from "../types/app";
import { computeRms, extractTimelineWaveformPeaks } from "./mixer";

const NORMALIZE_TARGET_RMS = 0.14;
const MAX_NORMALIZE_GAIN = 6.0;
const SILENCE_RMS_EPSILON = 1e-8;
const SOLO_MIN_GAIN = 0.8;

export type PreviewMonitorMode = "mix" | "original" | "translation";

export interface BoothPlaybackCallbacks {
  onStarted?: () => void;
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
  originalDurationSec: number;
  translationDurationSec: number;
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

export function resolvePreviewGains(
  settings: MixSettings,
  originalNormFactor: number,
  translationNormFactor: number,
  monitorMode: PreviewMonitorMode = "mix"
): { originalGain: number; translationGain: number } {
  const origNorm = settings.normalize ? originalNormFactor : 1;
  const transNorm = settings.normalize ? translationNormFactor : 1;

  if (monitorMode === "original") {
    return {
      originalGain: Math.max(SOLO_MIN_GAIN, settings.originalGain) * origNorm,
      translationGain: 0,
    };
  }

  if (monitorMode === "translation") {
    return {
      originalGain: 0,
      translationGain: Math.max(SOLO_MIN_GAIN, settings.translationGain) * transNorm,
    };
  }

  return {
    originalGain: settings.originalGain * origNorm,
    translationGain: settings.translationGain * transNorm,
  };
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
  private gainNode: GainNode | null = null;
  private rafId: number | null = null;
  private playing = false;
  private stoppedManually = false;
  private endedFired = false;
  private playToken = 0;
  private startedAtCtxTime = 0;
  private startOffsetSec = 0;
  private playbackRate = 1;
  private volume = 1;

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

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    this.volume = clamped;
    if (!this.gainNode) {
      return;
    }
    if (this.audioContext && typeof this.gainNode.gain.setTargetAtTime === "function") {
      this.gainNode.gain.setTargetAtTime(clamped, this.audioContext.currentTime, 0.015);
    } else {
      this.gainNode.gain.value = clamped;
    }
  }

  public async prepareContext(): Promise<AudioContext> {
    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
    }

    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }

    return this.audioContext;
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

    const ctx = await this.prepareContext();
    const buffer = this.audioBuffer;
    const duration = buffer.duration;
    const clampedRate = Math.max(0.25, Math.min(4, Number.isFinite(playbackRate) ? playbackRate : 1));
    const clampedOffset = Math.max(0, Math.min(duration, startOffsetSec));

    const token = ++this.playToken;
    const startTime = ctx.currentTime;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = clampedRate;

    let gain: GainNode | null = null;
    if (typeof ctx.createGain === "function") {
      gain = ctx.createGain();
      if (typeof gain.gain.setValueAtTime === "function") {
        gain.gain.setValueAtTime(this.volume, startTime);
      }
      gain.gain.value = this.volume;
      source.connect(gain);
      gain.connect(ctx.destination);
    } else {
      source.connect(ctx.destination);
    }

    this.sourceNode = source;
    this.gainNode = gain;
    this.playing = true;
    this.stoppedManually = false;
    this.endedFired = false;
    this.startedAtCtxTime = startTime;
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

    source.start(startTime, clampedOffset);
    callbacks?.onStarted?.();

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

    if (this.gainNode) {
      const gain = this.gainNode;
      this.gainNode = null;
      try {
        gain.disconnect();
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
  private peakBuckets = 120;
  private monitorMode: PreviewMonitorMode = "mix";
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

    this.originalBuffer = originalBuffer;
    this.translationBuffer = translationBuffer;
    this.originalMono = originalMono;
    this.translationMono = translationMono;
    this.peakBuckets = peakBuckets;
    this.originalNormFactor = computeNormalizeFactor(originalMono);
    this.translationNormFactor = computeNormalizeFactor(translationMono);
    this.pausedAtSec = 0;
    this.recomputeTimelinePeaks();

    return {
      originalBuffer,
      translationBuffer,
      originalMono,
      translationMono,
      originalPeaks: this.originalPeaks,
      translationPeaks: this.translationPeaks,
      originalDurationSec: this.getOriginalDurationSec(),
      translationDurationSec: this.getTranslationDurationSec(),
      durationSec: this.getDurationSec(),
    };
  }

  public getOriginalDurationSec(): number {
    return this.originalBuffer ? this.originalBuffer.duration : 0;
  }

  public getTranslationDurationSec(): number {
    return this.translationBuffer ? this.translationBuffer.duration : 0;
  }

  public getMonitorMode(): PreviewMonitorMode {
    return this.monitorMode;
  }

  public setMonitorMode(mode: PreviewMonitorMode): void {
    this.monitorMode = mode;
    if (!this.playing || !this.audioContext) {
      return;
    }
    this.applyNodesSmooth(this.audioContext.currentTime);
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
      const syncChanged = settings.syncOffsetMs !== this.settings.syncOffsetMs;
      this.settings = { ...settings };
      if (syncChanged) {
        this.recomputeTimelinePeaks();
      }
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
    const transGain = ctx.createGain();
    const hasStereoPanner = typeof ctx.createStereoPanner === "function";
    const origPanner = hasStereoPanner ? ctx.createStereoPanner() : null;
    const transPanner = hasStereoPanner ? ctx.createStereoPanner() : null;

    if (origPanner) {
      origGain.connect(origPanner);
      origPanner.connect(ctx.destination);
    } else {
      origGain.connect(ctx.destination);
    }

    if (transPanner) {
      transGain.connect(transPanner);
      transPanner.connect(ctx.destination);
    } else {
      transGain.connect(ctx.destination);
    }

    this.originalGainNode = origGain;
    this.originalPannerNode = origPanner;
    this.translationGainNode = transGain;
    this.translationPannerNode = transPanner;

    this.applyNodesImmediate(now);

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

    if (settings.syncOffsetMs !== prevSyncOffsetMs) {
      this.recomputeTimelinePeaks();
    }

    if (!this.playing || !this.audioContext) {
      return;
    }

    if (settings.syncOffsetMs !== prevSyncOffsetMs) {
      const current = this.getCurrentSec();
      void this.play(current, this.settings, this.callbacks);
      return;
    }

    this.applyNodesSmooth(this.audioContext.currentTime);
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

  private recomputeTimelinePeaks(): void {
    const totalDurationSec = this.getDurationSec();
    const offsetSec = this.settings.syncOffsetMs / 1000;
    this.originalPeaks = extractTimelineWaveformPeaks(
      this.originalMono,
      this.getOriginalSampleRate(),
      totalDurationSec,
      this.peakBuckets,
      0
    );
    this.translationPeaks = extractTimelineWaveformPeaks(
      this.translationMono,
      this.getTranslationSampleRate(),
      totalDurationSec,
      this.peakBuckets,
      offsetSec
    );
  }

  private applyNodesSmooth(now: number): void {
    const { originalGain, translationGain } = resolvePreviewGains(
      this.settings,
      this.originalNormFactor,
      this.translationNormFactor,
      this.monitorMode
    );
    const origPan = this.settings.stereoSplit ? -0.45 : 0;
    const transPan = this.settings.stereoSplit ? 0.25 : 0;

    if (this.originalGainNode) {
      if (typeof this.originalGainNode.gain.setTargetAtTime === "function") {
        this.originalGainNode.gain.setTargetAtTime(originalGain, now, 0.015);
      } else {
        this.originalGainNode.gain.value = originalGain;
      }
    }
    if (this.translationGainNode) {
      if (typeof this.translationGainNode.gain.setTargetAtTime === "function") {
        this.translationGainNode.gain.setTargetAtTime(translationGain, now, 0.015);
      } else {
        this.translationGainNode.gain.value = translationGain;
      }
    }
    if (this.originalPannerNode) {
      if (typeof this.originalPannerNode.pan.setTargetAtTime === "function") {
        this.originalPannerNode.pan.setTargetAtTime(origPan, now, 0.015);
      } else {
        this.originalPannerNode.pan.value = origPan;
      }
    }
    if (this.translationPannerNode) {
      if (typeof this.translationPannerNode.pan.setTargetAtTime === "function") {
        this.translationPannerNode.pan.setTargetAtTime(transPan, now, 0.015);
      } else {
        this.translationPannerNode.pan.value = transPan;
      }
    }
  }

  private applyNodesImmediate(now: number): void {
    const { originalGain, translationGain } = resolvePreviewGains(
      this.settings,
      this.originalNormFactor,
      this.translationNormFactor,
      this.monitorMode
    );
    const origPan = this.settings.stereoSplit ? -0.45 : 0;
    const transPan = this.settings.stereoSplit ? 0.25 : 0;

    if (this.originalGainNode) {
      if (typeof this.originalGainNode.gain.setValueAtTime === "function") {
        this.originalGainNode.gain.setValueAtTime(originalGain, now);
      }
      this.originalGainNode.gain.value = originalGain;
    }
    if (this.translationGainNode) {
      if (typeof this.translationGainNode.gain.setValueAtTime === "function") {
        this.translationGainNode.gain.setValueAtTime(translationGain, now);
      }
      this.translationGainNode.gain.value = translationGain;
    }
    if (this.originalPannerNode) {
      if (typeof this.originalPannerNode.pan.setValueAtTime === "function") {
        this.originalPannerNode.pan.setValueAtTime(origPan, now);
      }
      this.originalPannerNode.pan.value = origPan;
    }
    if (this.translationPannerNode) {
      if (typeof this.translationPannerNode.pan.setValueAtTime === "function") {
        this.translationPannerNode.pan.setValueAtTime(transPan, now);
      }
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
