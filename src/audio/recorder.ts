import { getCatalog, interpolate } from "../i18n";
import type { AudioInputDevice } from "../types/app";
import type {
  AppliedMicConstraints,
  MicOptions,
  RecordedAudio,
  VuLevels,
  VuLevelsListener,
} from "./types";

const PCM_WORKLET_PROCESSOR_NAME = "kabin-pcm-recorder-processor";
const MONITOR_OUTPUT_GAIN = 0.85;
const MONITOR_RAMP_TAU_SEC = 0.015;
const SILENT_SINK_GAIN = 1e-6;
const WORKLET_PROBE_TIMEOUT_MS = 600;
const WORKLET_FLUSH_TIMEOUT_MS = 150;
const SCRIPT_PROBE_TIMEOUT_MS = 1500;
const CONTEXT_RESUME_TIMEOUT_MS = 1500;
const SILENCE_PEAK_THRESHOLD = 1e-5;
const MAX_SYNC_COMPENSATION_MS = 500;
const MUTE_RAMP_SEC = 0.005;

export const WORKLET_BATCH_SIZE = 2048;
export const PCM_WORKLET_URL = "/pcm-recorder-worklet.js";
export const MAX_SESSION_AUDIO_BYTES = 150 * 1024 * 1024;
export const WAV_HEADER_HEADROOM_BYTES = 1024;
export const RECORDING_BITS_PER_SAMPLE = 16;
export const RECORDING_CHANNELS = 1;

export function computeMaxRecordingSamples(
  sampleRate: number,
  channels = RECORDING_CHANNELS,
  bitsPerSample = RECORDING_BITS_PER_SAMPLE,
  maxBytes = MAX_SESSION_AUDIO_BYTES,
  headerHeadroomBytes = WAV_HEADER_HEADROOM_BYTES
): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 0;
  }
  const safeChannels = Math.max(1, Math.round(channels));
  const bytesPerSample = Math.max(1, Math.round(bitsPerSample / 8));
  const bytesPerFrame = safeChannels * bytesPerSample;
  const effectiveHeadroom = Math.max(44, Math.round(headerHeadroomBytes));
  const usableBytes = Math.max(0, Math.floor(maxBytes) - effectiveHeadroom);
  return Math.floor(usableBytes / bytesPerFrame);
}

export function computeMaxRecordingDurationSec(
  sampleRate: number,
  channels = RECORDING_CHANNELS,
  bitsPerSample = RECORDING_BITS_PER_SAMPLE,
  maxBytes = MAX_SESSION_AUDIO_BYTES,
  headerHeadroomBytes = WAV_HEADER_HEADROOM_BYTES
): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 0;
  }
  const maxSamples = computeMaxRecordingSamples(
    sampleRate,
    channels,
    bitsPerSample,
    maxBytes,
    headerHeadroomBytes
  );
  return Math.floor(maxSamples / sampleRate);
}

export const MAX_RECORDING_DURATION_SEC = computeMaxRecordingDurationSec(48000);

export interface RecordingLimitReachedInfo {
  durationSec: number;
  maxBytes: number;
  sampleRate: number;
}

export type RecorderMicOptions = MicOptions & {
  onDeviceLost?: () => void;
  onMaxDurationReached?: (info: RecordingLimitReachedInfo) => void;
  maxBytes?: number;
};

const registeredWorkletContexts = new WeakSet<AudioContext>();

let pendingMicRelease: Promise<void> = Promise.resolve();

function enqueueMicRelease(task: () => Promise<void>): Promise<void> {
  const next = pendingMicRelease.then(task, task);
  pendingMicRelease = next.catch(() => undefined);
  return next;
}

export function extractFloat32Chunk(data: unknown): Float32Array | null {
  if (data instanceof Float32Array) {
    return data.length > 0 ? data : null;
  }
  if (data instanceof ArrayBuffer) {
    if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
      return null;
    }
    return new Float32Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
      return null;
    }
    return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  }
  return null;
}

export function downmixInputChannels(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) {
    return new Float32Array(0);
  }
  const frameCount = channels[0].length;
  if (frameCount === 0) {
    return new Float32Array(0);
  }
  if (channels.length === 1) {
    const copy = new Float32Array(frameCount);
    copy.set(channels[0]);
    return copy;
  }

  const out = new Float32Array(frameCount);
  const scale = 1 / channels.length;
  for (let ch = 0; ch < channels.length; ch++) {
    const data = channels[ch];
    const len = Math.min(frameCount, data.length);
    for (let i = 0; i < len; i++) {
      out[i] += data[i] * scale;
    }
  }
  return out;
}

export function measureSignalStats(
  samples: Float32Array,
  silenceThreshold = SILENCE_PEAK_THRESHOLD
): { rms: number; peak: number; isSilent: boolean } {
  if (samples.length === 0) {
    return { rms: 0, peak: 0, isSilent: true };
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) {
      continue;
    }
    const abs = Math.abs(s);
    sumSq += s * s;
    if (abs > peak) {
      peak = abs;
    }
  }

  const rms = Math.sqrt(sumSq / samples.length);
  return {
    rms,
    peak,
    isSilent: peak < silenceThreshold,
  };
}

function computeVuLevels(samples: Float32Array): VuLevels {
  const { rms, peak } = measureSignalStats(samples);
  return {
    rms: Math.min(1, rms),
    peak: Math.min(1, peak),
    clipping: peak >= 0.98,
  };
}

export function readAppliedConstraints(stream: MediaStream | null): AppliedMicConstraints {
  if (!stream) {
    return {};
  }
  const tracks = stream.getAudioTracks();
  if (tracks.length === 0) {
    return {};
  }
  const track = tracks[0];
  const settings = typeof track.getSettings === "function" ? track.getSettings() : {};
  const label = typeof track.label === "string" ? track.label.trim() : "";

  return {
    echoCancellation:
      typeof settings.echoCancellation === "boolean" ? settings.echoCancellation : undefined,
    autoGainControl:
      typeof settings.autoGainControl === "boolean" ? settings.autoGainControl : undefined,
    noiseSuppression:
      typeof settings.noiseSuppression === "boolean" ? settings.noiseSuppression : undefined,
    deviceLabel: label.length > 0 ? label : undefined,
  };
}

function buildAudioConstraints(
  options: MicOptions,
  deviceMode: "exact" | "ideal" | "none"
): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {
    echoCancellation: options.echoCancellation,
    autoGainControl: options.autoGainControl,
    noiseSuppression: options.noiseSuppression,
  };

  const trimmedId = options.deviceId?.trim() ?? "";
  if (trimmedId.length > 0 && deviceMode !== "none") {
    constraints.deviceId =
      deviceMode === "exact" ? { exact: trimmedId } : { ideal: trimmedId };
  }

  return constraints;
}

function createAudioContext(interactive: boolean): AudioContext {
  if (interactive) {
    try {
      return new AudioContext({ latencyHint: "interactive" });
    } catch {
      return new AudioContext();
    }
  }
  return new AudioContext();
}

async function resumeContextSafely(audioContext: AudioContext): Promise<void> {
  if (audioContext.state !== "suspended") {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      audioContext.resume(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CONTEXT_RESUME_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function openMicStream(options: MicOptions): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(getCatalog().audio.micApiUnavailable);
  }

  await pendingMicRelease;

  const hasDeviceId = Boolean(options.deviceId && options.deviceId.trim().length > 0);
  const attempts: Array<"exact" | "ideal" | "none"> = hasDeviceId
    ? ["exact", "ideal", "none"]
    : ["none"];

  let stream: MediaStream | null = null;
  let lastError: unknown = null;

  for (const mode of attempts) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildAudioConstraints(options, mode),
        video: false,
      });
      break;
    } catch (err: unknown) {
      lastError = err;
    }
  }

  if (!stream) {
    throw lastError instanceof Error
      ? lastError
      : new Error(getCatalog().audio.micAccessFailed);
  }

  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    throw new Error(getCatalog().audio.micNoTrack);
  }

  const track = audioTracks[0];
  track.enabled = true;

  if (track.readyState === "ended") {
    for (const t of stream.getTracks()) {
      t.stop();
    }
    throw new Error(getCatalog().audio.micUnavailable);
  }

  const applied = readAppliedConstraints(stream);
  const needsReapply =
    (typeof applied.echoCancellation === "boolean" &&
      applied.echoCancellation !== options.echoCancellation) ||
    (typeof applied.autoGainControl === "boolean" &&
      applied.autoGainControl !== options.autoGainControl) ||
    (typeof applied.noiseSuppression === "boolean" &&
      applied.noiseSuppression !== options.noiseSuppression);

  if (needsReapply && typeof track.applyConstraints === "function") {
    await track
      .applyConstraints({
        echoCancellation: options.echoCancellation,
        autoGainControl: options.autoGainControl,
        noiseSuppression: options.noiseSuppression,
      })
      .catch(() => undefined);
  }

  return stream;
}

export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  let counter = 0;
  const inputs: AudioInputDevice[] = [];

  for (const device of devices) {
    if (device.kind === "audioinput") {
      counter += 1;
      const trimmed = device.label.trim();
      inputs.push({
        deviceId: device.deviceId,
        label:
          trimmed.length > 0
            ? trimmed
            : interpolate(getCatalog().audio.micFallbackLabel, { index: counter }),
      });
    }
  }

  return inputs;
}

export function computeRoundTripLatencyMs(
  ctx: AudioContext | null
): { roundTripLatencyMs: number; recommendedSyncOffsetMs: number } {
  const baseLatencySec =
    ctx && typeof ctx.baseLatency === "number" && Number.isFinite(ctx.baseLatency) && ctx.baseLatency > 0
      ? ctx.baseLatency
      : 0;
  const outputLatencySec =
    ctx &&
    typeof ctx.outputLatency === "number" &&
    Number.isFinite(ctx.outputLatency) &&
    ctx.outputLatency > 0
      ? ctx.outputLatency
      : 0;
  const roundTripLatencyMs = Math.round((baseLatencySec + outputLatencySec) * 1000);
  const clampedMagnitude = Math.min(MAX_SYNC_COMPENSATION_MS, Math.max(0, roundTripLatencyMs));
  const recommendedSyncOffsetMs = clampedMagnitude === 0 ? 0 : -clampedMagnitude;
  return { roundTripLatencyMs, recommendedSyncOffsetMs };
}

export class MicMonitor {
  private audioContext: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private rafId: number | null = null;
  private running = false;
  private monitorOutputEnabled = false;
  private runToken = 0;
  private onLevels: VuLevelsListener | null = null;
  private levelListeners = new Set<VuLevelsListener>();
  private monitoredTrack: MediaStreamTrack | null = null;
  private trackEndedHandler: (() => void) | null = null;

  private detachTrackEndedListener(): void {
    if (this.monitoredTrack && this.trackEndedHandler) {
      if (typeof this.monitoredTrack.removeEventListener === "function") {
        this.monitoredTrack.removeEventListener("ended", this.trackEndedHandler);
      }
    }
    this.monitoredTrack = null;
    this.trackEndedHandler = null;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public isMonitorOutputEnabled(): boolean {
    return this.monitorOutputEnabled;
  }

  public getAppliedConstraints(): AppliedMicConstraints {
    return readAppliedConstraints(this.stream);
  }

  public subscribeLevels(listener: VuLevelsListener): () => void {
    this.levelListeners.add(listener);
    return () => {
      this.levelListeners.delete(listener);
    };
  }

  private emitLevels(levels: VuLevels): void {
    this.onLevels?.(levels);
    for (const listener of this.levelListeners) {
      listener(levels);
    }
  }

  public setMonitorOutput(enabled: boolean): void {
    this.monitorOutputEnabled = enabled;
    const gainNode = this.monitorGainNode;
    const ctx = this.audioContext;
    if (!gainNode || !ctx) {
      return;
    }

    if (enabled && ctx.state === "suspended") {
      void resumeContextSafely(ctx).catch(() => undefined);
    }

    const targetGain = enabled ? MONITOR_OUTPUT_GAIN : 0;
    const now = ctx.currentTime;
    if (typeof gainNode.gain.setTargetAtTime === "function") {
      if (typeof gainNode.gain.cancelScheduledValues === "function") {
        gainNode.gain.cancelScheduledValues(now);
      }
      gainNode.gain.setTargetAtTime(targetGain, now, MONITOR_RAMP_TAU_SEC);
    } else {
      gainNode.gain.value = targetGain;
    }
  }

  public async start(
    options: RecorderMicOptions,
    onLevels?: VuLevelsListener,
    monitorOutput?: boolean
  ): Promise<AppliedMicConstraints> {
    const token = ++this.runToken;
    const desiredMonitor =
      typeof monitorOutput === "boolean"
        ? monitorOutput
        : typeof options.monitorOutput === "boolean"
          ? options.monitorOutput
          : this.monitorOutputEnabled;

    await this.stopInternal(false);
    if (token !== this.runToken) {
      return {};
    }

    this.monitorOutputEnabled = desiredMonitor;
    this.onLevels = onLevels ?? null;

    const stream = await openMicStream(options);
    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return {};
    }

    let audioContext: AudioContext | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;
    let analyserNode: AnalyserNode | null = null;
    let monitorGainNode: GainNode | null = null;

    try {
      audioContext = createAudioContext(true);
      await resumeContextSafely(audioContext);

      if (token !== this.runToken) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        await audioContext.close().catch(() => undefined);
        return {};
      }

      sourceNode = audioContext.createMediaStreamSource(stream);
      analyserNode = audioContext.createAnalyser();
      analyserNode.fftSize = 1024;
      analyserNode.smoothingTimeConstant = 0.18;

      monitorGainNode = audioContext.createGain();
      const initialGain = this.monitorOutputEnabled ? MONITOR_OUTPUT_GAIN : 0;
      if (typeof monitorGainNode.gain.setValueAtTime === "function") {
        monitorGainNode.gain.setValueAtTime(initialGain, audioContext.currentTime);
      } else {
        monitorGainNode.gain.value = initialGain;
      }

      sourceNode.connect(analyserNode);
      sourceNode.connect(monitorGainNode);
      monitorGainNode.connect(audioContext.destination);
    } catch (err) {
      try {
        monitorGainNode?.disconnect();
      } catch {
      }
      try {
        sourceNode?.disconnect();
      } catch {
      }
      try {
        analyserNode?.disconnect();
      } catch {
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      if (audioContext && audioContext.state !== "closed") {
        await audioContext.close().catch(() => undefined);
      }
      throw err;
    }

    this.stream = stream;
    this.audioContext = audioContext;
    this.sourceNode = sourceNode;
    this.analyserNode = analyserNode;
    this.monitorGainNode = monitorGainNode;
    this.running = true;

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack && typeof audioTrack.addEventListener === "function") {
      const onTrackEnded = (): void => {
        if (!this.running || token !== this.runToken) {
          return;
        }
        options.onDeviceLost?.();
      };
      audioTrack.addEventListener("ended", onTrackEnded);
      this.monitoredTrack = audioTrack;
      this.trackEndedHandler = onTrackEnded;
    }

    const buffer = new Float32Array(analyserNode.fftSize);

    const tick = (): void => {
      if (!this.running || token !== this.runToken || !this.analyserNode) {
        return;
      }
      this.analyserNode.getFloatTimeDomainData(buffer);
      this.emitLevels(computeVuLevels(buffer));
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
    return this.getAppliedConstraints();
  }

  public async stop(): Promise<void> {
    await this.stopInternal(true);
  }

  private async stopInternal(invalidateToken: boolean): Promise<void> {
    const wasRunning = this.running;
    if (invalidateToken) {
      this.runToken += 1;
    }
    this.running = false;
    this.monitorOutputEnabled = false;
    this.onLevels = null;
    this.detachTrackEndedListener();

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.monitorGainNode) {
      try {
        this.monitorGainNode.gain.value = 0;
        this.monitorGainNode.disconnect();
      } catch {
      }
      this.monitorGainNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
      }
      this.sourceNode = null;
    }

    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch {
      }
      this.analyserNode = null;
    }

    const activeStream = this.stream;
    this.stream = null;
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        track.stop();
      }
    }

    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx && ctx.state !== "closed") {
      await enqueueMicRelease(async () => {
        await ctx.close().catch(() => undefined);
      });
    }

    if (wasRunning && this.levelListeners.size > 0) {
      this.emitLevels({ rms: 0, peak: 0, clipping: false });
    }
  }

  public async dispose(): Promise<void> {
    await this.stop();
    this.levelListeners.clear();
  }
}

export class PcmRecorder {
  private audioContext: AudioContext | null = null;
  private ownsAudioContext = true;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private syncStartSample = 0;
  private sampleRate = 48000;
  private startLatencyMs = 0;
  private lastRoundTripLatencyMs = 0;
  private lastRecommendedSyncOffsetMs = 0;
  private captureState: "idle" | "recording" | "flushing" = "idle";
  private muted = false;
  private scriptMuteGain = 1;
  private scriptRampStartGain = 1;
  private scriptRampTargetGain = 1;
  private scriptRampStep = 0;
  private scriptRampTotal = 0;
  private runToken = 0;
  private captureEngine: "worklet" | "script-processor" = "worklet";
  private onLevels: VuLevelsListener | null = null;
  private levelListeners = new Set<VuLevelsListener>();
  private firstFrameResolve: ((timestampMs: number) => void) | null = null;
  private flushAckResolve: (() => void) | null = null;
  private stateChangeHandler: (() => void) | null = null;
  private stateChangeContext: AudioContext | null = null;
  private monitoredTrack: MediaStreamTrack | null = null;
  private trackEndedHandler: (() => void) | null = null;
  private onDeviceLost: (() => void) | null = null;
  private deviceLostNotified = false;
  private onMaxDurationReached: ((info: RecordingLimitReachedInfo) => void) | null = null;
  private maxAudioBytes = MAX_SESSION_AUDIO_BYTES;
  private limitReachedNotified = false;
  private autoStoppedPromise: Promise<RecordedAudio> | null = null;
  private nextSyncId = 0;
  private pendingSyncId: number | null = null;
  private stopPromise: Promise<RecordedAudio> | null = null;
  private captureArmedMs = 0;
  private lastVuEmitMs = 0;
  private vuWindowSumSq = 0;
  private vuWindowSamples = 0;
  private vuWindowPeak = 0;

  public isRecording(): boolean {
    return this.captureState === "recording";
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    const nextMuted = Boolean(muted);
    const changed = nextMuted !== this.muted;
    this.muted = nextMuted;
    if (changed) {
      this.scriptRampStartGain = this.scriptMuteGain;
      this.scriptRampTargetGain = nextMuted ? 0 : 1;
      this.scriptRampStep = 0;
      this.scriptRampTotal = Math.max(1, Math.round(this.sampleRate * MUTE_RAMP_SEC));
    }
    if (this.workletNode && typeof this.workletNode.port.postMessage === "function") {
      try {
        this.workletNode.port.postMessage({ type: "mute", muted: nextMuted });
      } catch {
      }
    }
    if (this.muted) {
      this.vuWindowSumSq = 0;
      this.vuWindowSamples = 0;
      this.vuWindowPeak = 0;
      this.emitLevels({ rms: 0, peak: 0, clipping: false });
    }
  }

  public subscribeLevels(listener: VuLevelsListener): () => void {
    this.levelListeners.add(listener);
    return () => {
      this.levelListeners.delete(listener);
    };
  }

  private emitLevels(levels: VuLevels): void {
    this.onLevels?.(levels);
    for (const listener of this.levelListeners) {
      listener(levels);
    }
  }

  private detachTrackEndedListener(): void {
    if (this.monitoredTrack && this.trackEndedHandler) {
      if (typeof this.monitoredTrack.removeEventListener === "function") {
        this.monitoredTrack.removeEventListener("ended", this.trackEndedHandler);
      }
    }
    this.monitoredTrack = null;
    this.trackEndedHandler = null;
  }

  private notifyDeviceLost(token: number): void {
    if (this.deviceLostNotified || this.captureState !== "recording" || token !== this.runToken) {
      return;
    }
    this.deviceLostNotified = true;
    this.onDeviceLost?.();
  }

  public markSyncStart(): number {
    if (this.captureState !== "recording") {
      return 0;
    }
    this.syncStartSample = this.totalSamples;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
    if (this.workletNode && typeof this.workletNode.port?.postMessage === "function") {
      const syncId = ++this.nextSyncId;
      this.pendingSyncId = syncId;
      try {
        this.workletNode.port.postMessage({ type: "mark-sync", syncId });
      } catch {
        if (this.pendingSyncId === syncId) {
          this.pendingSyncId = null;
        }
      }
    } else {
      this.pendingSyncId = null;
    }
    return this.syncStartSample;
  }

  public getElapsedSec(): number {
    return this.sampleRate > 0
      ? Math.max(0, this.totalSamples - this.syncStartSample) / this.sampleRate
      : 0;
  }

  public getAppliedConstraints(): AppliedMicConstraints {
    return readAppliedConstraints(this.stream);
  }

  public getRecommendedSyncOffsetMs(): number {
    return this.lastRecommendedSyncOffsetMs;
  }

  public getRoundTripLatencyMs(): number {
    return this.lastRoundTripLatencyMs;
  }

  public async start(
    options: RecorderMicOptions,
    onLevels?: VuLevelsListener,
    externalContext?: AudioContext
  ): Promise<{ firstFrameTimestampMs: number; recommendedSyncOffsetMs?: number }> {
    if (this.captureState !== "idle" || this.stream || this.audioContext || this.stopPromise) {
      await this.stop();
    }

    const token = ++this.runToken;

    this.chunks = [];
    this.totalSamples = 0;
    this.syncStartSample = 0;
    this.startLatencyMs = 0;
    this.lastRoundTripLatencyMs = 0;
    this.lastRecommendedSyncOffsetMs = 0;
    this.muted = false;
    this.scriptMuteGain = 1;
    this.scriptRampStartGain = 1;
    this.scriptRampTargetGain = 1;
    this.scriptRampStep = 0;
    this.scriptRampTotal = 0;
    this.lastVuEmitMs = 0;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
    this.captureEngine = "worklet";
    this.onLevels = onLevels ?? null;
    this.onDeviceLost = options.onDeviceLost ?? null;
    this.deviceLostNotified = false;
    this.onMaxDurationReached = options.onMaxDurationReached ?? null;
    this.maxAudioBytes =
      typeof options.maxBytes === "number" &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : MAX_SESSION_AUDIO_BYTES;
    this.limitReachedNotified = false;
    this.autoStoppedPromise = null;
    this.pendingSyncId = null;

    const recordOptions: MicOptions = {
      deviceId: options.deviceId,
      echoCancellation: options.echoCancellation,
      autoGainControl: options.autoGainControl,
      noiseSuppression: options.noiseSuppression,
      monitorOutput: false,
    };

    const stream = await openMicStream(recordOptions);
    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      throw new Error(getCatalog().audio.recordingCancelled);
    }

    const providedContext = externalContext ?? options.externalContext;
    const useExternalContext = Boolean(providedContext && providedContext.state !== "closed");
    let audioContext: AudioContext | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;
    let silentGain: GainNode | null = null;

    try {
      audioContext = useExternalContext ? providedContext! : createAudioContext(false);
      await resumeContextSafely(audioContext);

      if (token !== this.runToken) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        if (!useExternalContext && audioContext.state !== "closed") {
          await audioContext.close().catch(() => undefined);
        }
        throw new Error(getCatalog().audio.recordingCancelled);
      }

      sourceNode = audioContext.createMediaStreamSource(stream);
      silentGain = audioContext.createGain();
      if (typeof silentGain.gain.setValueAtTime === "function") {
        silentGain.gain.setValueAtTime(SILENT_SINK_GAIN, audioContext.currentTime);
      } else {
        silentGain.gain.value = SILENT_SINK_GAIN;
      }
      silentGain.connect(audioContext.destination);
    } catch (err) {
      try {
        silentGain?.disconnect();
      } catch {
      }
      try {
        sourceNode?.disconnect();
      } catch {
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      if (!useExternalContext && audioContext && audioContext.state !== "closed") {
        await audioContext.close().catch(() => undefined);
      }
      throw err;
    }

    this.stream = stream;
    this.audioContext = audioContext;
    this.ownsAudioContext = !useExternalContext;
    this.sampleRate = audioContext.sampleRate;

    const onStateChange = (): void => {
      if (
        this.captureState === "recording" &&
        this.audioContext &&
        this.audioContext.state === "suspended"
      ) {
        void this.audioContext.resume().catch(() => undefined);
      }
    };
    if (typeof audioContext.addEventListener === "function") {
      audioContext.addEventListener("statechange", onStateChange);
      this.stateChangeHandler = onStateChange;
      this.stateChangeContext = audioContext;
    } else if (this.ownsAudioContext) {
      audioContext.onstatechange = onStateChange;
    }

    this.sourceNode = sourceNode;
    this.silentGain = silentGain;
    this.captureState = "recording";
    this.captureArmedMs = performance.now();

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack && typeof audioTrack.addEventListener === "function") {
      const onTrackEnded = (): void => {
        this.notifyDeviceLost(token);
      };
      audioTrack.addEventListener("ended", onTrackEnded);
      this.monitoredTrack = audioTrack;
      this.trackEndedHandler = onTrackEnded;
    }

    const workletFirstFrame = await this.tryAttachWorkletAndVerify(
      audioContext,
      sourceNode,
      silentGain,
      token
    );

    if (token !== this.runToken) {
      throw new Error(getCatalog().audio.recordingCancelled);
    }

    if (this.captureState !== "recording") {
      await this.stop().catch(() => undefined);
      throw new Error(getCatalog().audio.recordingCancelled);
    }

    if (workletFirstFrame !== null) {
      this.captureEngine = "worklet";
      const latency = computeRoundTripLatencyMs(audioContext);
      this.lastRoundTripLatencyMs = latency.roundTripLatencyMs;
      this.lastRecommendedSyncOffsetMs = latency.recommendedSyncOffsetMs;
      return {
        firstFrameTimestampMs: workletFirstFrame,
        recommendedSyncOffsetMs: latency.recommendedSyncOffsetMs,
      };
    }

    this.chunks = [];
    this.totalSamples = 0;
    this.syncStartSample = 0;
    this.pendingSyncId = null;
    this.lastVuEmitMs = 0;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
    this.captureArmedMs = performance.now();
    this.startLatencyMs = 0;

    const scriptFirstFrame = await this.attachScriptProcessorAndVerify(
      audioContext,
      sourceNode,
      silentGain,
      token
    );

    if (token !== this.runToken) {
      throw new Error(getCatalog().audio.recordingCancelled);
    }

    if (this.captureState !== "recording") {
      await this.stop().catch(() => undefined);
      throw new Error(getCatalog().audio.recordingCancelled);
    }

    if (scriptFirstFrame !== null) {
      this.captureEngine = "script-processor";
      const latency = computeRoundTripLatencyMs(audioContext);
      this.lastRoundTripLatencyMs = latency.roundTripLatencyMs;
      this.lastRecommendedSyncOffsetMs = latency.recommendedSyncOffsetMs;
      return {
        firstFrameTimestampMs: scriptFirstFrame,
        recommendedSyncOffsetMs: latency.recommendedSyncOffsetMs,
      };
    }

    await this.stop().catch(() => undefined);
    throw new Error(getCatalog().audio.micNoData);
  }

  public stop(): Promise<RecordedAudio> {
    if (this.stopPromise) {
      return this.stopPromise;
    }
    if (this.autoStoppedPromise) {
      const pending = this.autoStoppedPromise;
      this.autoStoppedPromise = null;
      return pending;
    }
    let finished = false;
    let promise: Promise<RecordedAudio> | null = null;
    promise = this.performStop(() => {
      finished = true;
      if (promise !== null && this.stopPromise === promise) {
        this.stopPromise = null;
      }
    });
    if (!finished) {
      this.stopPromise = promise;
    }
    return promise;
  }

  private async performStop(onFinally: () => void): Promise<RecordedAudio> {
    try {
      const wasRecording = this.captureState !== "idle";
      this.runToken += 1;
      this.detachTrackEndedListener();

    if (this.firstFrameResolve) {
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve(performance.now());
    }

    if (
      this.captureState === "recording" &&
      this.workletNode &&
      (this.totalSamples > 0 || this.pendingSyncId !== null) &&
      this.audioContext?.state === "running" &&
      typeof this.workletNode.port.postMessage === "function"
    ) {
      this.captureState = "flushing";
      await this.flushWorkletWithTimeout(this.workletNode, WORKLET_FLUSH_TIMEOUT_MS);
    }

    this.pendingSyncId = null;
    this.captureState = "idle";

    const ctx = this.audioContext;
    const ownsCtx = this.ownsAudioContext;
    const latency = computeRoundTripLatencyMs(ctx);
    this.lastRoundTripLatencyMs = latency.roundTripLatencyMs;
    this.lastRecommendedSyncOffsetMs = latency.recommendedSyncOffsetMs;

    this.detachWorklet();
    this.detachScriptProcessor();

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
      }
      this.sourceNode = null;
    }

    if (this.silentGain) {
      try {
        this.silentGain.gain.value = 0;
        this.silentGain.disconnect();
      } catch {
      }
      this.silentGain = null;
    }

    const activeStream = this.stream;
    this.stream = null;
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        track.stop();
      }
    }

    if (this.stateChangeContext && this.stateChangeHandler) {
      if (typeof this.stateChangeContext.removeEventListener === "function") {
        this.stateChangeContext.removeEventListener("statechange", this.stateChangeHandler);
      }
      this.stateChangeHandler = null;
      this.stateChangeContext = null;
    }

    this.audioContext = null;
    this.ownsAudioContext = true;
    if (ctx && ownsCtx) {
      ctx.onstatechange = null;
      if (ctx.state !== "closed") {
        await enqueueMicRelease(async () => {
          await ctx.close().catch(() => undefined);
        });
      }
    }

    const trimStart = Math.min(this.syncStartSample, this.totalSamples);
    const outputLength = Math.max(0, this.totalSamples - trimStart);
    const samples = new Float32Array(outputLength);
    let readPos = 0;
    let writeOffset = 0;
    for (const chunk of this.chunks) {
      const chunkEnd = readPos + chunk.length;
      if (chunkEnd > trimStart) {
        const sliceStart = Math.max(0, trimStart - readPos);
        const slice = sliceStart > 0 ? chunk.subarray(sliceStart) : chunk;
        samples.set(slice, writeOffset);
        writeOffset += slice.length;
      }
      readPos = chunkEnd;
    }

    this.chunks = [];
    this.totalSamples = 0;
    this.syncStartSample = 0;
    this.muted = false;
    this.scriptMuteGain = 1;
    this.scriptRampStartGain = 1;
    this.scriptRampTargetGain = 1;
    this.scriptRampStep = 0;
    this.scriptRampTotal = 0;
    this.onLevels = null;
    this.onDeviceLost = null;
    this.deviceLostNotified = false;
    this.onMaxDurationReached = null;
    this.limitReachedNotified = false;

    if (wasRecording && this.levelListeners.size > 0) {
      this.emitLevels({ rms: 0, peak: 0, clipping: false });
    }

    const durationSec = this.sampleRate > 0 ? samples.length / this.sampleRate : 0;
    const stats = measureSignalStats(samples);

      return {
        samples,
        sampleRate: this.sampleRate,
        durationSec,
        startLatencyMs: this.startLatencyMs,
        peakLevel: stats.peak,
        rmsLevel: stats.rms,
        isSilent: stats.isSilent,
        captureEngine: this.captureEngine,
        recommendedSyncOffsetMs: latency.recommendedSyncOffsetMs,
        roundTripLatencyMs: latency.roundTripLatencyMs,
      };
    } finally {
      onFinally();
    }
  }

  public async dispose(): Promise<void> {
    await this.stop().catch(() => undefined);
    this.levelListeners.clear();
  }

  private flushWorkletWithTimeout(node: AudioWorkletNode, timeoutMs: number): Promise<void> {
    if (this.audioContext?.state !== "running") {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (this.flushAckResolve === finish) {
          this.flushAckResolve = null;
        }
        resolve();
      };

      this.flushAckResolve = finish;
      timer = setTimeout(finish, timeoutMs);

      try {
        node.port.postMessage({ type: "flush" });
      } catch {
        finish();
      }
    });
  }

  private applyScriptMuteRamp(samples: Float32Array): void {
    if (this.scriptRampTotal === 0) {
      if (this.scriptMuteGain === 1) {
        return;
      }
      if (this.scriptMuteGain === 0) {
        samples.fill(0);
        return;
      }
    }
    for (let i = 0; i < samples.length; i += 1) {
      if (this.scriptRampTotal > 0 && this.scriptRampStep < this.scriptRampTotal) {
        this.scriptRampStep += 1;
        const t = this.scriptRampStep / this.scriptRampTotal;
        const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
        this.scriptMuteGain =
          this.scriptRampStartGain +
          (this.scriptRampTargetGain - this.scriptRampStartGain) * eased;
        if (this.scriptRampStep >= this.scriptRampTotal) {
          this.scriptMuteGain = this.scriptRampTargetGain;
          this.scriptRampTotal = 0;
        }
      }
      samples[i] *= this.scriptMuteGain;
    }
  }

  private handleChunk(chunk: Float32Array, muteHandled = false): void {
    if (this.captureState === "idle" || chunk.length === 0) {
      return;
    }

    if (this.firstFrameResolve) {
      const now = performance.now();
      this.startLatencyMs = Math.max(0, now - this.captureArmedMs);
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve(now);
    }

    let capturedChunk = !muteHandled && this.muted ? new Float32Array(chunk.length) : chunk;
    const maxSamples = computeMaxRecordingSamples(
      this.sampleRate,
      RECORDING_CHANNELS,
      RECORDING_BITS_PER_SAMPLE,
      this.maxAudioBytes,
      WAV_HEADER_HEADROOM_BYTES
    );
    let reachedLimit = false;
    if (maxSamples > 0) {
      if (this.totalSamples >= maxSamples) {
        this.triggerLimitAutoStop();
        return;
      }
      const remaining = maxSamples - this.totalSamples;
      if (capturedChunk.length >= remaining) {
        if (capturedChunk.length > remaining) {
          capturedChunk = capturedChunk.subarray(0, remaining);
        }
        reachedLimit = true;
      }
    }
    this.chunks.push(capturedChunk);
    this.totalSamples += capturedChunk.length;

    if (reachedLimit) {
      this.triggerLimitAutoStop();
      return;
    }

    if (this.captureState !== "recording") {
      return;
    }

    const hasListeners = this.onLevels !== null || this.levelListeners.size > 0;
    if (hasListeners) {
      if (this.muted) {
        const now = performance.now();
        if (now - this.lastVuEmitMs >= 16) {
          this.lastVuEmitMs = now;
          this.vuWindowSumSq = 0;
          this.vuWindowSamples = 0;
          this.vuWindowPeak = 0;
          this.emitLevels({ rms: 0, peak: 0, clipping: false });
        }
        return;
      }

      for (let i = 0; i < capturedChunk.length; i += 1) {
        const s = capturedChunk[i];
        if (!Number.isFinite(s)) {
          continue;
        }
        const abs = Math.abs(s);
        this.vuWindowSumSq += s * s;
        if (abs > this.vuWindowPeak) {
          this.vuWindowPeak = abs;
        }
      }
      this.vuWindowSamples += capturedChunk.length;

      const now = performance.now();
      if (now - this.lastVuEmitMs >= 16) {
        const rms =
          this.vuWindowSamples > 0
            ? Math.min(1, Math.sqrt(this.vuWindowSumSq / this.vuWindowSamples))
            : 0;
        const peak = Math.min(1, this.vuWindowPeak);
        this.lastVuEmitMs = now;
        this.vuWindowSumSq = 0;
        this.vuWindowSamples = 0;
        this.vuWindowPeak = 0;
        this.emitLevels({
          rms,
          peak,
          clipping: peak >= 0.98,
        });
      }
    }
  }

  private triggerLimitAutoStop(): void {
    if (this.limitReachedNotified || this.captureState !== "recording") {
      return;
    }
    this.limitReachedNotified = true;
    const callback = this.onMaxDurationReached;
    const info: RecordingLimitReachedInfo = {
      durationSec: this.getElapsedSec(),
      maxBytes: this.maxAudioBytes,
      sampleRate: this.sampleRate,
    };
    const stopTask = this.stop();
    this.autoStoppedPromise = stopTask;
    void stopTask.catch(() => undefined);
    if (callback) {
      queueMicrotask(() => {
        callback(info);
      });
    }
  }

  private detachWorklet(): void {
    if (this.flushAckResolve) {
      const resolve = this.flushAckResolve;
      this.flushAckResolve = null;
      resolve();
    }
    if (!this.workletNode) {
      return;
    }
    const node = this.workletNode;
    this.workletNode = null;
    node.port.onmessage = null;
    node.onprocessorerror = null;
    if (typeof node.port?.postMessage === "function") {
      try {
        node.port.postMessage({ type: "flush" });
      } catch {
      }
    }
    try {
      node.disconnect();
    } catch {
    }
  }

  private detachScriptProcessor(): void {
    if (!this.scriptNode) {
      return;
    }
    const node = this.scriptNode;
    this.scriptNode = null;
    node.onaudioprocess = null;
    try {
      node.disconnect();
    } catch {
    }
  }

  private waitForFirstFrame(timeoutMs: number): Promise<number | null> {
    if (this.totalSamples > 0) {
      return Promise.resolve(performance.now());
    }

    return new Promise<number | null>((resolve) => {
      let settled = false;
      const finish = (timestampMs: number | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
        }
        if (this.firstFrameResolve === onFirstFrame) {
          this.firstFrameResolve = null;
        }
        resolve(timestampMs);
      };

      const onFirstFrame = (timestampMs: number): void => {
        finish(timestampMs);
      };

      const timer = setTimeout(() => {
        finish(null);
      }, timeoutMs);

      this.firstFrameResolve = onFirstFrame;
    });
  }

  private async tryAttachWorkletAndVerify(
    audioContext: AudioContext,
    sourceNode: MediaStreamAudioSourceNode,
    silentGain: GainNode,
    token: number
  ): Promise<number | null> {
    if (!audioContext.audioWorklet || typeof AudioWorkletNode === "undefined") {
      return null;
    }

    try {
      if (!registeredWorkletContexts.has(audioContext)) {
        await audioContext.audioWorklet.addModule(PCM_WORKLET_URL);
        registeredWorkletContexts.add(audioContext);
      }
      if (this.captureState !== "recording" || token !== this.runToken) {
        return null;
      }

      const workletNode = new AudioWorkletNode(audioContext, PCM_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });

      let processorErrored = false;
      let startupVerified = false;
      workletNode.onprocessorerror = (): void => {
        processorErrored = true;
        if (startupVerified) {
          this.notifyDeviceLost(token);
        }
      };

      workletNode.port.onmessage = (event: MessageEvent<unknown>): void => {
        const data = event.data;
        if (data && typeof data === "object" && "type" in data) {
          const typed = data as { type?: unknown; buffer?: unknown; syncId?: unknown };
          if (typed.type === "flushed") {
            if (this.flushAckResolve) {
              const resolve = this.flushAckResolve;
              this.flushAckResolve = null;
              resolve();
            }
            return;
          }
          if (typed.type === "sync-ack") {
            if (
              (this.captureState === "recording" || this.captureState === "flushing") &&
              this.pendingSyncId !== null &&
              (typed.syncId === undefined || typed.syncId === this.pendingSyncId)
            ) {
              this.pendingSyncId = null;
              this.syncStartSample = this.totalSamples;
              this.vuWindowSumSq = 0;
              this.vuWindowSamples = 0;
              this.vuWindowPeak = 0;
            }
            return;
          }
          if (typed.type === "pcm") {
            const chunk = extractFloat32Chunk(typed.buffer);
            if (chunk) {
              this.handleChunk(chunk, true);
            }
            return;
          }
        }
        const chunk = extractFloat32Chunk(data);
        if (chunk) {
          this.handleChunk(chunk, false);
        }
      };

      if (this.muted && typeof workletNode.port.postMessage === "function") {
        try {
          workletNode.port.postMessage({ type: "mute", muted: true });
        } catch {
        }
      }

      const framePromise = this.waitForFirstFrame(WORKLET_PROBE_TIMEOUT_MS);

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      this.workletNode = workletNode;

      await resumeContextSafely(audioContext);

      if (token !== this.runToken) {
        if (this.workletNode === workletNode) {
          this.detachWorklet();
        }
        return null;
      }

      if (this.captureState !== "recording") {
        this.detachWorklet();
        return null;
      }

      const firstFrameMs = await framePromise;
      if (token !== this.runToken) {
        if (this.workletNode === workletNode) {
          this.detachWorklet();
        }
        return null;
      }

      if (firstFrameMs !== null && !processorErrored && this.totalSamples > 0) {
        startupVerified = true;
        return firstFrameMs;
      }

      this.detachWorklet();
      try {
        sourceNode.disconnect();
      } catch {
      }
      return null;
    } catch {
      if (token === this.runToken) {
        this.detachWorklet();
      }
      return null;
    }
  }

  private async attachScriptProcessorAndVerify(
    audioContext: AudioContext,
    sourceNode: MediaStreamAudioSourceNode,
    silentGain: GainNode,
    token: number
  ): Promise<number | null> {
    if (typeof audioContext.createScriptProcessor !== "function") {
      return null;
    }

    let scriptNode: ScriptProcessorNode;
    try {
      scriptNode = audioContext.createScriptProcessor(2048, 2, 1);
    } catch {
      scriptNode = audioContext.createScriptProcessor(2048, 1, 1);
    }

    scriptNode.onaudioprocess = (event: AudioProcessingEvent): void => {
      const inputBuffer = event.inputBuffer;
      const numChannels = Math.max(1, inputBuffer.numberOfChannels);
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < numChannels; ch++) {
        channels.push(inputBuffer.getChannelData(ch));
      }
      const downmixed = downmixInputChannels(channels);
      this.applyScriptMuteRamp(downmixed);
      this.handleChunk(downmixed, true);

      const outputBuffer = event.outputBuffer;
      for (let ch = 0; ch < outputBuffer.numberOfChannels; ch++) {
        outputBuffer.getChannelData(ch).fill(0);
      }
    };

    const framePromise = this.waitForFirstFrame(SCRIPT_PROBE_TIMEOUT_MS);

    sourceNode.connect(scriptNode);
    scriptNode.connect(silentGain);
    this.scriptNode = scriptNode;

    await resumeContextSafely(audioContext);

    if (token !== this.runToken) {
      if (this.scriptNode === scriptNode) {
        this.detachScriptProcessor();
      }
      return null;
    }

    if (this.captureState !== "recording") {
      this.detachScriptProcessor();
      return null;
    }

    const firstFrameMs = await framePromise;
    if (token !== this.runToken) {
      if (this.scriptNode === scriptNode) {
        this.detachScriptProcessor();
      }
      return null;
    }

    if (firstFrameMs !== null && this.totalSamples > 0) {
      return firstFrameMs;
    }

    this.detachScriptProcessor();
    return null;
  }
}
