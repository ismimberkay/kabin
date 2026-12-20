import type { AudioInputDevice } from "../types/app";
import type { AppliedMicConstraints, MicOptions, RecordedAudio, VuLevels } from "./types";

const PCM_WORKLET_PROCESSOR_NAME = "kabin-pcm-recorder-processor";
const MONITOR_OUTPUT_GAIN = 0.85;
const MONITOR_RAMP_TAU_SEC = 0.015;
const SILENT_SINK_GAIN = 1e-6;
const WORKLET_PROBE_TIMEOUT_MS = 600;
const SCRIPT_PROBE_TIMEOUT_MS = 1500;
const CONTEXT_RESUME_TIMEOUT_MS = 1500;
const SILENCE_PEAK_THRESHOLD = 1e-5;

const PCM_WORKLET_SOURCE = `
class KabinPcmRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.hasInput = false;
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      this.hasInput = true;
      const frameCount = input[0].length;
      const channelCount = input.length;
      const copy = new Float32Array(frameCount);
      if (channelCount === 1) {
        copy.set(input[0]);
      } else {
        const scale = 1 / channelCount;
        for (let ch = 0; ch < channelCount; ch++) {
          const chData = input[ch];
          if (!chData) {
            continue;
          }
          for (let i = 0; i < frameCount; i++) {
            copy[i] += chData[i] * scale;
          }
        }
      }
      this.port.postMessage(copy.buffer, [copy.buffer]);
    } else if (this.hasInput && output && output.length > 0 && output[0] && output[0].length > 0) {
      const silence = new Float32Array(output[0].length);
      this.port.postMessage(silence.buffer, [silence.buffer]);
    }
    if (output) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
    }
    return true;
  }
}
registerProcessor("${PCM_WORKLET_PROCESSOR_NAME}", KabinPcmRecorderProcessor);
`;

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
    throw new Error("Microphone API is unavailable in this environment.");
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
      : new Error("Mikrofona erişilemedi. Sistem izinlerini kontrol et.");
  }

  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    throw new Error("Aktif mikrofon kanalı bulunamadı.");
  }

  const track = audioTracks[0];
  track.enabled = true;

  if (track.readyState === "ended") {
    for (const t of stream.getTracks()) {
      t.stop();
    }
    throw new Error("Seçili mikrofon şu an kullanılamıyor.");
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
        label: trimmed.length > 0 ? trimmed : `Mikrofon ${counter}`,
      });
    }
  }

  return inputs;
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

  public isRunning(): boolean {
    return this.running;
  }

  public isMonitorOutputEnabled(): boolean {
    return this.monitorOutputEnabled;
  }

  public getAppliedConstraints(): AppliedMicConstraints {
    return readAppliedConstraints(this.stream);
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
    options: MicOptions,
    onLevels: (levels: VuLevels) => void,
    monitorOutput?: boolean
  ): Promise<AppliedMicConstraints> {
    const desiredMonitor =
      typeof monitorOutput === "boolean"
        ? monitorOutput
        : typeof options.monitorOutput === "boolean"
          ? options.monitorOutput
          : this.monitorOutputEnabled;

    await this.stop();
    const token = ++this.runToken;
    this.monitorOutputEnabled = desiredMonitor;

    const stream = await openMicStream(options);
    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return {};
    }

    const audioContext = createAudioContext(true);
    await resumeContextSafely(audioContext);

    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      await audioContext.close().catch(() => undefined);
      return {};
    }

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 1024;
    analyserNode.smoothingTimeConstant = 0.18;

    const monitorGainNode = audioContext.createGain();
    const initialGain = this.monitorOutputEnabled ? MONITOR_OUTPUT_GAIN : 0;
    if (typeof monitorGainNode.gain.setValueAtTime === "function") {
      monitorGainNode.gain.setValueAtTime(initialGain, audioContext.currentTime);
    } else {
      monitorGainNode.gain.value = initialGain;
    }

    sourceNode.connect(analyserNode);
    sourceNode.connect(monitorGainNode);
    monitorGainNode.connect(audioContext.destination);

    this.stream = stream;
    this.audioContext = audioContext;
    this.sourceNode = sourceNode;
    this.analyserNode = analyserNode;
    this.monitorGainNode = monitorGainNode;
    this.running = true;

    const buffer = new Float32Array(analyserNode.fftSize);

    const tick = (): void => {
      if (!this.running || token !== this.runToken || !this.analyserNode) {
        return;
      }
      this.analyserNode.getFloatTimeDomainData(buffer);
      onLevels(computeVuLevels(buffer));
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
    return this.getAppliedConstraints();
  }

  public async stop(): Promise<void> {
    this.runToken += 1;
    this.running = false;
    this.monitorOutputEnabled = false;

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
  }
}

export class PcmRecorder {
  private audioContext: AudioContext | null = null;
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
  private recording = false;
  private captureEngine: "worklet" | "script-processor" = "worklet";
  private onLevels: ((levels: VuLevels) => void) | null = null;
  private firstFrameResolve: ((timestampMs: number) => void) | null = null;
  private captureArmedMs = 0;
  private lastVuEmitMs = 0;
  private vuWindowSumSq = 0;
  private vuWindowSamples = 0;
  private vuWindowPeak = 0;

  public isRecording(): boolean {
    return this.recording;
  }

  public markSyncStart(): number {
    if (!this.recording) {
      return 0;
    }
    this.syncStartSample = this.totalSamples;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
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

  public async start(
    options: MicOptions,
    onLevels?: (levels: VuLevels) => void
  ): Promise<{ firstFrameTimestampMs: number }> {
    if (this.recording) {
      await this.stop();
    }

    this.chunks = [];
    this.totalSamples = 0;
    this.syncStartSample = 0;
    this.startLatencyMs = 0;
    this.lastVuEmitMs = 0;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
    this.captureEngine = "worklet";
    this.onLevels = onLevels ?? null;

    const recordOptions: MicOptions = {
      deviceId: options.deviceId,
      echoCancellation: options.echoCancellation,
      autoGainControl: options.autoGainControl,
      noiseSuppression: options.noiseSuppression,
      monitorOutput: false,
    };

    const stream = await openMicStream(recordOptions);
    const audioContext = createAudioContext(false);
    await resumeContextSafely(audioContext);

    this.stream = stream;
    this.audioContext = audioContext;
    this.sampleRate = audioContext.sampleRate;

    audioContext.onstatechange = (): void => {
      if (this.recording && this.audioContext && this.audioContext.state === "suspended") {
        void this.audioContext.resume().catch(() => undefined);
      }
    };

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const silentGain = audioContext.createGain();
    if (typeof silentGain.gain.setValueAtTime === "function") {
      silentGain.gain.setValueAtTime(SILENT_SINK_GAIN, audioContext.currentTime);
    } else {
      silentGain.gain.value = SILENT_SINK_GAIN;
    }
    silentGain.connect(audioContext.destination);

    this.sourceNode = sourceNode;
    this.silentGain = silentGain;
    this.recording = true;
    this.captureArmedMs = performance.now();

    const workletFirstFrame = await this.tryAttachWorkletAndVerify(
      audioContext,
      sourceNode,
      silentGain
    );

    if (workletFirstFrame !== null) {
      this.captureEngine = "worklet";
      return { firstFrameTimestampMs: workletFirstFrame };
    }

    if (!this.recording) {
      throw new Error("Kayıt başlatılırken durduruldu.");
    }

    const scriptFirstFrame = await this.attachScriptProcessorAndVerify(
      audioContext,
      sourceNode,
      silentGain
    );

    if (scriptFirstFrame !== null) {
      this.captureEngine = "script-processor";
      return { firstFrameTimestampMs: scriptFirstFrame };
    }

    await this.stop().catch(() => undefined);
    throw new Error(
      "Mikrofondan ses verisi alınamadı. Mikrofon iznini ve seçili cihazı kontrol et."
    );
  }

  public async stop(): Promise<RecordedAudio> {
    this.recording = false;

    if (this.firstFrameResolve) {
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve(performance.now());
    }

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

    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx) {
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
    this.onLevels = null;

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
    };
  }

  private handleChunk(chunk: Float32Array): void {
    if (!this.recording || chunk.length === 0) {
      return;
    }

    if (this.firstFrameResolve) {
      const now = performance.now();
      this.startLatencyMs = Math.max(0, now - this.captureArmedMs);
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve(now);
    }

    this.chunks.push(chunk);
    this.totalSamples += chunk.length;

    if (this.onLevels) {
      for (let i = 0; i < chunk.length; i += 1) {
        const s = chunk[i];
        const abs = Math.abs(s);
        this.vuWindowSumSq += s * s;
        if (abs > this.vuWindowPeak) {
          this.vuWindowPeak = abs;
        }
      }
      this.vuWindowSamples += chunk.length;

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
        this.onLevels({
          rms,
          peak,
          clipping: peak >= 0.98,
        });
      }
    }
  }

  private detachWorklet(): void {
    if (!this.workletNode) {
      return;
    }
    const node = this.workletNode;
    this.workletNode = null;
    node.port.onmessage = null;
    node.onprocessorerror = null;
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
    silentGain: GainNode
  ): Promise<number | null> {
    if (!audioContext.audioWorklet || typeof AudioWorkletNode === "undefined") {
      return null;
    }

    const blob = new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);

    try {
      await audioContext.audioWorklet.addModule(blobUrl);
      if (!this.recording) {
        return null;
      }

      const workletNode = new AudioWorkletNode(audioContext, PCM_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });

      let processorErrored = false;
      workletNode.onprocessorerror = (): void => {
        processorErrored = true;
      };

      workletNode.port.onmessage = (event: MessageEvent<unknown>): void => {
        const chunk = extractFloat32Chunk(event.data);
        if (chunk) {
          this.handleChunk(chunk);
        }
      };

      const framePromise = this.waitForFirstFrame(WORKLET_PROBE_TIMEOUT_MS);

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      this.workletNode = workletNode;

      await resumeContextSafely(audioContext);

      const firstFrameMs = await framePromise;
      if (firstFrameMs !== null && !processorErrored && this.totalSamples > 0) {
        return firstFrameMs;
      }

      this.detachWorklet();
      try {
        sourceNode.disconnect();
      } catch {
      }
      return null;
    } catch {
      this.detachWorklet();
      return null;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private async attachScriptProcessorAndVerify(
    audioContext: AudioContext,
    sourceNode: MediaStreamAudioSourceNode,
    silentGain: GainNode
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
      this.handleChunk(downmixInputChannels(channels));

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

    const firstFrameMs = await framePromise;
    if (firstFrameMs !== null && this.totalSamples > 0) {
      return firstFrameMs;
    }

    this.detachScriptProcessor();
    return null;
  }
}
