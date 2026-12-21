import { getCatalog } from "../i18n";
import type { MixSettings } from "../types/app";
import {
  computeRms,
  createSoftLimitCurve,
  extractTimelineWaveformPeaks,
  SOFT_LIMIT_DRIVE_HEADROOM,
  STEREO_SPLIT_ORIGINAL_PAN,
  STEREO_SPLIT_TRANSLATION_PAN,
} from "./mixer";

const NORMALIZE_TARGET_RMS = 0.14;
const MAX_NORMALIZE_GAIN = 6.0;
const SILENCE_RMS_EPSILON = 1e-8;
const SOLO_MIN_GAIN = 0.8;
const CONTEXT_RESUME_TIMEOUT_MS = 1500;
export const MIN_LOOP_SPAN_SEC = 0.25;

let cachedSoftLimitCurve: Float32Array<ArrayBuffer> | null = null;
let sharedDecodeContext: AudioContext | null = null;
let sharedDecodeCtor: typeof AudioContext | null = null;
let activeSharedDecodes = 0;

function getSharedSoftLimitCurve(): Float32Array<ArrayBuffer> {
  if (!cachedSoftLimitCurve) {
    cachedSoftLimitCurve = createSoftLimitCurve(
      4097,
      SOFT_LIMIT_DRIVE_HEADROOM
    ) as Float32Array<ArrayBuffer>;
  }
  return cachedSoftLimitCurve;
}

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
  onError?: (err: unknown) => void;
}

export interface LoopRange {
  startSec: number | null;
  endSec: number | null;
}

async function resumeAudioContextWithTimeout(ctx: AudioContext): Promise<void> {
  if (ctx.state !== "suspended") {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.resolve(ctx.resume()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(getCatalog().audio.audioEngineTimeout));
        }, CONTEXT_RESUME_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if (err instanceof Error) {
      throw err;
    }
    throw new Error(getCatalog().audio.audioEngineFailed);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function setParamTargetSmooth(param: AudioParam, value: number, now: number, tau = 0.015): void {
  if (typeof param.setTargetAtTime === "function") {
    if (typeof param.cancelScheduledValues === "function") {
      param.cancelScheduledValues(now);
    }
    param.setTargetAtTime(value, now, tau);
  } else {
    param.value = value;
  }
}

function computeNormalizeFactor(samples: Float32Array): number {
  const rms = computeRms(samples);
  if (!Number.isFinite(rms) || rms <= SILENCE_RMS_EPSILON) {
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

export async function decodeAudioBytes(
  bytes: Uint8Array,
  existingContext?: AudioContext
): Promise<AudioBuffer> {
  const copy = bytes.slice().buffer;
  if (existingContext && existingContext.state !== "closed") {
    return existingContext.decodeAudioData(copy);
  }

  if (
    !sharedDecodeContext ||
    sharedDecodeContext.state === "closed" ||
    sharedDecodeCtor !== AudioContext
  ) {
    sharedDecodeContext = new AudioContext();
    sharedDecodeCtor = AudioContext;
  }

  const ctx = sharedDecodeContext;
  activeSharedDecodes += 1;
  try {
    return await ctx.decodeAudioData(copy);
  } finally {
    activeSharedDecodes = Math.max(0, activeSharedDecodes - 1);
    if (activeSharedDecodes === 0 && sharedDecodeContext === ctx) {
      sharedDecodeContext = null;
      sharedDecodeCtor = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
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
  private ownsAudioContext = true;
  private audioBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private rafId: number | null = null;
  private playing = false;
  private stoppedManually = false;
  private endedFired = false;
  private playToken = 0;
  private loadToken = 0;
  private startedAtCtxTime = 0;
  private startOffsetSec = 0;
  private playbackRate = 1;
  private volume = 1;

  public async load(bytes: Uint8Array): Promise<AudioBuffer> {
    this.stop();
    const token = ++this.loadToken;
    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
      this.ownsAudioContext = true;
    }
    const buffer = await decodeAudioBytes(bytes, this.audioContext);
    if (token !== this.loadToken || !this.audioContext || this.audioContext.state === "closed") {
      return buffer;
    }
    this.audioBuffer = buffer;
    return buffer;
  }

  public getAudioContext(): AudioContext | null {
    return this.audioContext;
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
    if (this.audioContext) {
      setParamTargetSmooth(this.gainNode.gain, clamped, this.audioContext.currentTime, 0.015);
    } else {
      this.gainNode.gain.value = clamped;
    }
  }

  public async prepareContext(externalContext?: AudioContext): Promise<AudioContext> {
    if (externalContext && externalContext.state !== "closed") {
      if (this.audioContext && this.audioContext !== externalContext) {
        this.stop();
        const oldCtx = this.audioContext;
        const ownedOld = this.ownsAudioContext;
        this.audioContext = externalContext;
        this.ownsAudioContext = false;
        if (ownedOld && oldCtx.state !== "closed") {
          await oldCtx.close().catch(() => undefined);
        }
      } else {
        this.audioContext = externalContext;
        this.ownsAudioContext = false;
      }
    } else if (!this.audioContext || this.audioContext.state === "closed") {
      if (this.playing || this.sourceNode || this.gainNode || this.rafId !== null) {
        this.stop();
      }
      this.audioContext = new AudioContext();
      this.ownsAudioContext = true;
    }

    const activeCtx = this.audioContext ?? externalContext!;
    if (activeCtx.state === "suspended") {
      await resumeAudioContextWithTimeout(activeCtx);
    }

    return activeCtx;
  }

  public async play(
    playbackRate = 1,
    callbacks?: BoothPlaybackCallbacks,
    startOffsetSec = 0
  ): Promise<void> {
    if (!this.audioBuffer) {
      throw new Error(getCatalog().audio.noBoothBuffer);
    }

    this.stop();
    const token = ++this.playToken;

    const ctx = await this.prepareContext();
    if (
      token !== this.playToken ||
      !this.audioBuffer ||
      !this.audioContext ||
      this.audioContext.state === "closed"
    ) {
      return;
    }

    const buffer = this.audioBuffer;
    const duration = buffer.duration;
    const clampedRate = Math.max(0.25, Math.min(4, Number.isFinite(playbackRate) ? playbackRate : 1));
    const clampedOffset = Math.max(0, Math.min(duration, startOffsetSec));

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
      if (!this.playing || token !== this.playToken) {
        return;
      }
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
    this.loadToken += 1;
    this.stop();
    this.audioBuffer = null;

    if (this.audioContext) {
      const ctx = this.audioContext;
      const owns = this.ownsAudioContext;
      this.audioContext = null;
      this.ownsAudioContext = true;
      if (owns && ctx.state !== "closed") {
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
  private playbackRate = 1;
  private loopStartSec: number | null = null;
  private loopEndSec: number | null = null;

  private originalSource: AudioBufferSourceNode | null = null;
  private translationSource: AudioBufferSourceNode | null = null;
  private originalGainNode: GainNode | null = null;
  private translationGainNode: GainNode | null = null;
  private originalPannerNode: StereoPannerNode | null = null;
  private translationPannerNode: StereoPannerNode | null = null;
  private masterPreGainNode: GainNode | null = null;
  private masterLimiterNode: WaveShaperNode | null = null;

  private settings: MixSettings = {
    originalGain: 0.3,
    translationGain: 0.8,
    syncOffsetMs: 0,
    normalize: false,
    stereoSplit: false,
  };

  private callbacks: DualTrackCallbacks | undefined;
  private rafId: number | null = null;
  private loopTimerId: ReturnType<typeof setTimeout> | null = null;
  private endTimerId: ReturnType<typeof setTimeout> | null = null;
  private playing = false;
  private playToken = 0;
  private loadToken = 0;
  private startedAtCtxTime = 0;
  private startFromSec = 0;
  private pausedAtSec = 0;

  private ensureAudioContext(): AudioContext {
    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
    }
    return this.audioContext;
  }

  public async load(
    originalBytes: Uint8Array,
    translationBytes: Uint8Array,
    peakBuckets = 120,
    initialSettings?: MixSettings
  ): Promise<DualTrackLoadResult> {
    this.stop();
    const token = ++this.loadToken;

    if (initialSettings) {
      this.settings = { ...initialSettings };
    }

    const ctx = this.ensureAudioContext();
    const [originalBuffer, translationBuffer] = await Promise.all([
      decodeAudioBytes(originalBytes, ctx),
      decodeAudioBytes(translationBytes, ctx),
    ]);

    const originalMono = audioBufferToMono(originalBuffer);
    const translationMono = audioBufferToMono(translationBuffer);

    if (token !== this.loadToken || !this.audioContext || this.audioContext.state === "closed") {
      const safeOffsetSec =
        (Number.isFinite(this.settings.syncOffsetMs) ? this.settings.syncOffsetMs : 0) / 1000;
      return {
        originalBuffer,
        translationBuffer,
        originalMono,
        translationMono,
        originalPeaks: [],
        translationPeaks: [],
        originalDurationSec: originalBuffer.duration,
        translationDurationSec: translationBuffer.duration,
        durationSec: Math.max(originalBuffer.duration, Math.max(0, translationBuffer.duration + safeOffsetSec)),
      };
    }

    this.originalBuffer = originalBuffer;
    this.translationBuffer = translationBuffer;
    this.originalMono = originalMono;
    this.translationMono = translationMono;
    this.peakBuckets = peakBuckets;
    this.originalNormFactor = computeNormalizeFactor(originalMono);
    this.translationNormFactor = computeNormalizeFactor(translationMono);
    this.pausedAtSec = 0;
    this.loopStartSec = null;
    this.loopEndSec = null;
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

  public getPlaybackRate(): number {
    return this.playbackRate;
  }

  public setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(4, Number.isFinite(rate) ? rate : 1));
    if (clamped === this.playbackRate) {
      return;
    }
    const wasPlaying = this.playing;
    const current = this.getCurrentSec();
    this.playbackRate = clamped;
    if (wasPlaying) {
      this.restartPlayback(current);
    }
  }

  public getLoopRange(): LoopRange {
    return {
      startSec: this.loopStartSec,
      endSec: this.loopEndSec,
    };
  }

  public setLoopRange(startSec: number | null, endSec: number | null): void {
    let nextStart: number | null = null;
    let nextEnd: number | null = null;

    if (
      startSec !== null &&
      endSec !== null &&
      Number.isFinite(startSec) &&
      Number.isFinite(endSec)
    ) {
      const duration = this.getDurationSec();
      const maxBound = duration > 0 ? duration : Number.POSITIVE_INFINITY;
      const lo = Math.max(0, Math.min(maxBound, Math.min(startSec, endSec)));
      const hi = Math.max(lo, Math.min(maxBound, Math.max(startSec, endSec)));

      if (hi - lo >= MIN_LOOP_SPAN_SEC) {
        nextStart = lo;
        nextEnd = hi;
      }
    }

    if (nextStart === this.loopStartSec && nextEnd === this.loopEndSec) {
      return;
    }

    this.loopStartSec = nextStart;
    this.loopEndSec = nextEnd;

    if (this.playing) {
      const current = this.getCurrentSec();
      const restartSec =
        nextStart !== null && nextEnd !== null && current >= nextEnd
          ? nextStart
          : current;
      this.restartPlayback(restartSec);
    }
  }

  public getDurationSec(): number {
    const origDur = this.originalBuffer ? this.originalBuffer.duration : 0;
    const transDur = this.translationBuffer ? this.translationBuffer.duration : 0;
    const safeOffsetMs = Number.isFinite(this.settings.syncOffsetMs) ? this.settings.syncOffsetMs : 0;
    const offsetSec = safeOffsetMs / 1000;
    const transEnd = Math.max(0, transDur + offsetSec);
    return Math.max(origDur, transEnd);
  }

  public getCurrentSec(): number {
    const duration = this.getDurationSec();
    if (!this.playing || !this.audioContext) {
      return Math.max(0, Math.min(duration, this.pausedAtSec));
    }

    const elapsed = (this.audioContext.currentTime - this.startedAtCtxTime) * this.playbackRate;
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
      throw new Error(getCatalog().audio.noPreviewBuffer);
    }

    if (settings) {
      const syncChanged = settings.syncOffsetMs !== this.settings.syncOffsetMs;
      this.settings = { ...settings };
      if (syncChanged) {
        this.recomputeTimelinePeaks();
        this.clampLoopToDuration();
      }
    }

    if (callbacks) {
      this.callbacks = callbacks;
    }

    const duration = this.getDurationSec();
    const targetSec = Math.max(0, Math.min(duration, fromSec ?? this.pausedAtSec));
    this.pausedAtSec = targetSec;

    this.teardownPlayback();
    const token = ++this.playToken;

    const ctx = this.ensureAudioContext();

    if (ctx.state === "suspended") {
      await resumeAudioContextWithTimeout(ctx);
    }

    if (token !== this.playToken || !this.audioContext || this.audioContext.state === "closed") {
      return;
    }

    const now = ctx.currentTime;

    const origGain = ctx.createGain();
    const transGain = ctx.createGain();
    if ("channelCount" in origGain) {
      try {
        origGain.channelCount = 1;
        origGain.channelCountMode = "explicit";
      } catch {
      }
    }
    if ("channelCount" in transGain) {
      try {
        transGain.channelCount = 1;
        transGain.channelCountMode = "explicit";
      } catch {
      }
    }

    const hasStereoPanner = typeof ctx.createStereoPanner === "function";
    const origPanner = hasStereoPanner ? ctx.createStereoPanner() : null;
    const transPanner = hasStereoPanner ? ctx.createStereoPanner() : null;

    let masterSink: AudioNode = ctx.destination;
    let masterPreGain: GainNode | null = null;
    let masterLimiter: WaveShaperNode | null = null;

    if (typeof ctx.createWaveShaper === "function") {
      masterPreGain = ctx.createGain();
      const driveScale = 1 / SOFT_LIMIT_DRIVE_HEADROOM;
      if (typeof masterPreGain.gain.setValueAtTime === "function") {
        masterPreGain.gain.setValueAtTime(driveScale, now);
      }
      masterPreGain.gain.value = driveScale;

      masterLimiter = ctx.createWaveShaper();
      masterLimiter.curve = getSharedSoftLimitCurve();
      masterLimiter.oversample = "2x";

      masterPreGain.connect(masterLimiter);
      masterLimiter.connect(ctx.destination);
      masterSink = masterPreGain;
    }

    if (origPanner) {
      origGain.connect(origPanner);
      origPanner.connect(masterSink);
    } else {
      origGain.connect(masterSink);
    }

    if (transPanner) {
      transGain.connect(transPanner);
      transPanner.connect(masterSink);
    } else {
      transGain.connect(masterSink);
    }

    this.originalGainNode = origGain;
    this.originalPannerNode = origPanner;
    this.translationGainNode = transGain;
    this.translationPannerNode = transPanner;
    this.masterPreGainNode = masterPreGain;
    this.masterLimiterNode = masterLimiter;

    this.applyNodesImmediate(now);

    const hasActiveLoop =
      this.loopStartSec !== null &&
      this.loopEndSec !== null &&
      this.loopEndSec - this.loopStartSec >= MIN_LOOP_SPAN_SEC &&
      targetSec < this.loopEndSec;
    const playUntilSec = hasActiveLoop ? this.loopEndSec! : duration;

    let scheduledSources = 0;
    let endedSources = 0;
    let maxScheduledEndSec = targetSec;

    if (this.originalBuffer && targetSec < this.originalBuffer.duration) {
      const origEndSec = Math.min(this.originalBuffer.duration, playUntilSec);
      const origSliceDuration = Math.max(0, origEndSec - targetSec);
      if (origSliceDuration > 0) {
        const origSource = ctx.createBufferSource();
        origSource.buffer = this.originalBuffer;
        if (origSource.playbackRate) {
          origSource.playbackRate.value = this.playbackRate;
        }
        scheduledSources += 1;
        maxScheduledEndSec = Math.max(maxScheduledEndSec, origEndSec);
        let origEnded = false;
        origSource.onended = (): void => {
          if (origEnded || token !== this.playToken) {
            return;
          }
          origEnded = true;
          endedSources += 1;
        };
        origSource.connect(origGain);
        origSource.start(now, targetSec, origSliceDuration / this.playbackRate);
        this.originalSource = origSource;
      }
    }

    if (this.translationBuffer) {
      const safeOffsetMs = Number.isFinite(this.settings.syncOffsetMs)
        ? this.settings.syncOffsetMs
        : 0;
      const offsetSec = safeOffsetMs / 1000;
      const transOffset = targetSec - offsetSec;

      if (transOffset >= 0) {
        const transEndInBuf = Math.min(this.translationBuffer.duration, playUntilSec - offsetSec);
        const transSliceDuration = Math.max(0, transEndInBuf - transOffset);
        if (transOffset < this.translationBuffer.duration && transSliceDuration > 0) {
          const transSource = ctx.createBufferSource();
          transSource.buffer = this.translationBuffer;
          if (transSource.playbackRate) {
            transSource.playbackRate.value = this.playbackRate;
          }
          scheduledSources += 1;
          maxScheduledEndSec = Math.max(maxScheduledEndSec, transEndInBuf + offsetSec);
          let transEnded = false;
          transSource.onended = (): void => {
            if (transEnded || token !== this.playToken) {
              return;
            }
            transEnded = true;
            endedSources += 1;
          };
          transSource.connect(transGain);
          transSource.start(now, transOffset, transSliceDuration / this.playbackRate);
          this.translationSource = transSource;
        }
      } else {
        const transSliceDuration = Math.max(
          0,
          Math.min(this.translationBuffer.duration, playUntilSec - offsetSec)
        );
        if (transSliceDuration > 0) {
          const delaySec = -transOffset / this.playbackRate;
          const transSource = ctx.createBufferSource();
          transSource.buffer = this.translationBuffer;
          if (transSource.playbackRate) {
            transSource.playbackRate.value = this.playbackRate;
          }
          scheduledSources += 1;
          maxScheduledEndSec = Math.max(maxScheduledEndSec, offsetSec + transSliceDuration);
          let transEnded = false;
          transSource.onended = (): void => {
            if (transEnded || token !== this.playToken) {
              return;
            }
            transEnded = true;
            endedSources += 1;
          };
          transSource.connect(transGain);
          transSource.start(now + delaySec, 0, transSliceDuration / this.playbackRate);
          this.translationSource = transSource;
        }
      }
    }

    this.playing = true;
    this.startedAtCtxTime = now;
    this.startFromSec = targetSec;
    this.pausedAtSec = targetSec;

    if (hasActiveLoop) {
      const loopEndSec = this.loopEndSec!;
      const loopDelayMs = Math.max(
        0,
        Math.round(((loopEndSec - targetSec) / this.playbackRate) * 1000)
      );
      this.loopTimerId = setTimeout(() => {
        this.loopTimerId = null;
        if (
          !this.playing ||
          token !== this.playToken ||
          this.loopStartSec === null ||
          this.loopEndSec === null ||
          this.loopEndSec - this.loopStartSec < MIN_LOOP_SPAN_SEC
        ) {
          return;
        }
        const totalDuration = this.getDurationSec();
        this.callbacks?.onProgress?.(this.loopStartSec, totalDuration);
        if (!this.playing || token !== this.playToken) {
          return;
        }
        this.restartPlayback(this.loopStartSec);
      }, loopDelayMs);
    } else {
      let lastObservedCtxTime = now;
      let stalledChecks = 0;
      const scheduleEndCheck = (delayMs: number): void => {
        this.endTimerId = setTimeout(() => {
          this.endTimerId = null;
          if (!this.playing || token !== this.playToken || !this.audioContext) {
            return;
          }

          const totalDuration = this.getDurationSec();
          const nowCtxTime = this.audioContext.currentTime;
          const elapsed = (nowCtxTime - this.startedAtCtxTime) * this.playbackRate;
          const currentSec = Math.max(0, Math.min(totalDuration, this.startFromSec + elapsed));
          const allSourcesEnded =
            scheduledSources > 0 &&
            endedSources >= scheduledSources &&
            maxScheduledEndSec >= totalDuration - 1e-6;

          if (currentSec >= totalDuration || allSourcesEnded) {
            this.callbacks?.onProgress?.(totalDuration, totalDuration);
            if (!this.playing || token !== this.playToken) {
              return;
            }
            this.pausedAtSec = 0;
            this.teardownPlayback();
            this.callbacks?.onEnded?.();
            return;
          }

          if (nowCtxTime > lastObservedCtxTime) {
            lastObservedCtxTime = nowCtxTime;
            stalledChecks = 0;
          } else {
            stalledChecks += 1;
          }

          if (stalledChecks <= 10) {
            const remainingDelayMs = Math.max(
              30,
              Math.ceil(((totalDuration - currentSec) / this.playbackRate) * 1000) + 30
            );
            scheduleEndCheck(remainingDelayMs);
          }
        }, delayMs);
      };

      const initialEndDelayMs = Math.max(
        0,
        Math.ceil(((duration - targetSec) / this.playbackRate) * 1000) + 30
      );
      scheduleEndCheck(initialEndDelayMs);
    }

    const tick = (): void => {
      if (!this.playing || token !== this.playToken || !this.audioContext) {
        return;
      }

      const totalDuration = this.getDurationSec();
      const elapsed = (this.audioContext.currentTime - this.startedAtCtxTime) * this.playbackRate;
      const currentSec = Math.max(0, Math.min(totalDuration, this.startFromSec + elapsed));

      if (
        hasActiveLoop &&
        this.loopStartSec !== null &&
        this.loopEndSec !== null &&
        currentSec >= this.loopEndSec
      ) {
        this.callbacks?.onProgress?.(this.loopStartSec, totalDuration);
        if (!this.playing || token !== this.playToken) {
          return;
        }
        this.restartPlayback(this.loopStartSec);
        return;
      }

      this.callbacks?.onProgress?.(currentSec, totalDuration);

      if (!this.playing || token !== this.playToken) {
        return;
      }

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
      this.clampLoopToDuration();
    }

    if (!this.playing || !this.audioContext) {
      return;
    }

    if (settings.syncOffsetMs !== prevSyncOffsetMs) {
      const current = this.getCurrentSec();
      this.restartPlayback(current);
      return;
    }

    this.applyNodesSmooth(this.audioContext.currentTime);
  }

  public pause(): void {
    if (this.playing) {
      this.pausedAtSec = this.getCurrentSec();
    }
    this.teardownPlayback();
  }

  public stop(): void {
    this.pausedAtSec = 0;
    this.teardownPlayback();
  }

  public async dispose(): Promise<void> {
    this.loadToken += 1;
    this.stop();
    this.originalBuffer = null;
    this.translationBuffer = null;
    this.originalMono = new Float32Array(0);
    this.translationMono = new Float32Array(0);
    this.originalPeaks = [];
    this.translationPeaks = [];
    this.loopStartSec = null;
    this.loopEndSec = null;
    this.callbacks = undefined;

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }
  }

  private restartPlayback(fromSec: number): void {
    void this.play(fromSec, this.settings, this.callbacks).catch((err) => {
      this.teardownPlayback();
      this.callbacks?.onError?.(err);
    });
  }

  private recomputeTimelinePeaks(): void {
    const totalDurationSec = this.getDurationSec();
    const safeOffsetMs = Number.isFinite(this.settings.syncOffsetMs)
      ? this.settings.syncOffsetMs
      : 0;
    const offsetSec = safeOffsetMs / 1000;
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
    const origScale = !this.settings.stereoSplit && this.originalPannerNode ? Math.SQRT2 : 1;
    const transScale = !this.settings.stereoSplit && this.translationPannerNode ? Math.SQRT2 : 1;
    const effectiveOrigGain = originalGain * origScale;
    const effectiveTransGain = translationGain * transScale;
    const origPan = this.settings.stereoSplit ? STEREO_SPLIT_ORIGINAL_PAN : 0;
    const transPan = this.settings.stereoSplit ? STEREO_SPLIT_TRANSLATION_PAN : 0;

    if (this.originalGainNode) {
      setParamTargetSmooth(this.originalGainNode.gain, effectiveOrigGain, now, 0.015);
    }
    if (this.translationGainNode) {
      setParamTargetSmooth(this.translationGainNode.gain, effectiveTransGain, now, 0.015);
    }
    if (this.originalPannerNode) {
      setParamTargetSmooth(this.originalPannerNode.pan, origPan, now, 0.015);
    }
    if (this.translationPannerNode) {
      setParamTargetSmooth(this.translationPannerNode.pan, transPan, now, 0.015);
    }
  }

  private applyNodesImmediate(now: number): void {
    const { originalGain, translationGain } = resolvePreviewGains(
      this.settings,
      this.originalNormFactor,
      this.translationNormFactor,
      this.monitorMode
    );
    const origScale = !this.settings.stereoSplit && this.originalPannerNode ? Math.SQRT2 : 1;
    const transScale = !this.settings.stereoSplit && this.translationPannerNode ? Math.SQRT2 : 1;
    const effectiveOrigGain = originalGain * origScale;
    const effectiveTransGain = translationGain * transScale;
    const origPan = this.settings.stereoSplit ? STEREO_SPLIT_ORIGINAL_PAN : 0;
    const transPan = this.settings.stereoSplit ? STEREO_SPLIT_TRANSLATION_PAN : 0;

    if (this.originalGainNode) {
      if (typeof this.originalGainNode.gain.setValueAtTime === "function") {
        this.originalGainNode.gain.setValueAtTime(effectiveOrigGain, now);
      }
      this.originalGainNode.gain.value = effectiveOrigGain;
    }
    if (this.translationGainNode) {
      if (typeof this.translationGainNode.gain.setValueAtTime === "function") {
        this.translationGainNode.gain.setValueAtTime(effectiveTransGain, now);
      }
      this.translationGainNode.gain.value = effectiveTransGain;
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

  private clampLoopToDuration(): void {
    if (this.loopStartSec !== null && this.loopEndSec !== null) {
      const newDuration = this.getDurationSec();
      const lo = Math.max(0, Math.min(newDuration, this.loopStartSec));
      const hi = Math.max(lo, Math.min(newDuration, this.loopEndSec));
      if (hi - lo >= MIN_LOOP_SPAN_SEC) {
        this.loopStartSec = lo;
        this.loopEndSec = hi;
      } else {
        this.loopStartSec = null;
        this.loopEndSec = null;
      }
    }
  }

  private teardownPlayback(): void {
    this.playToken += 1;
    this.playing = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.loopTimerId !== null) {
      clearTimeout(this.loopTimerId);
      this.loopTimerId = null;
    }

    if (this.endTimerId !== null) {
      clearTimeout(this.endTimerId);
      this.endTimerId = null;
    }

    if (this.originalSource) {
      const src = this.originalSource;
      this.originalSource = null;
      src.onended = null;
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
      src.onended = null;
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
      this.masterPreGainNode,
      this.masterLimiterNode,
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
    this.masterPreGainNode = null;
    this.masterLimiterNode = null;
  }
}
