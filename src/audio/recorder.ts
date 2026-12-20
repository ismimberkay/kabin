import type { AudioInputDevice } from "../types/app";
import type { MicOptions, RecordedAudio, VuLevels } from "./types";

const PCM_WORKLET_PROCESSOR_NAME = "kabin-pcm-recorder-processor";

const PCM_WORKLET_SOURCE = `
class KabinPcmRecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      const channel = input[0];
      const copy = new Float32Array(channel.length);
      copy.set(channel);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor("${PCM_WORKLET_PROCESSOR_NAME}", KabinPcmRecorderProcessor);
`;

function computeVuLevels(samples: Float32Array): VuLevels {
  if (samples.length === 0) {
    return { rms: 0, peak: 0, clipping: false };
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    sumSq += abs * abs;
    if (abs > peak) {
      peak = abs;
    }
  }

  return {
    rms: Math.sqrt(sumSq / samples.length),
    peak,
    clipping: peak >= 0.98,
  };
}

function buildAudioConstraints(options: MicOptions, includeDeviceId: boolean): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {
    echoCancellation: options.echoCancellation,
    autoGainControl: options.autoGainControl,
    noiseSuppression: options.noiseSuppression,
  };

  if (includeDeviceId && options.deviceId && options.deviceId.trim().length > 0) {
    constraints.deviceId = { exact: options.deviceId };
  }

  return constraints;
}

async function openMicStream(options: MicOptions): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone API is unavailable in this environment.");
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: buildAudioConstraints(options, true),
      video: false,
    });
  } catch (err: unknown) {
    if (options.deviceId && options.deviceId.trim().length > 0) {
      return await navigator.mediaDevices.getUserMedia({
        audio: buildAudioConstraints(options, false),
        video: false,
      });
    }
    throw err;
  }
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
  private rafId: number | null = null;
  private running = false;
  private runToken = 0;

  public isRunning(): boolean {
    return this.running;
  }

  public async start(options: MicOptions, onLevels: (levels: VuLevels) => void): Promise<void> {
    await this.stop();
    const token = ++this.runToken;

    const stream = await openMicStream(options);
    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    const audioContext = new AudioContext();
    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    if (token !== this.runToken) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      await audioContext.close().catch(() => undefined);
      return;
    }

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 1024;
    analyserNode.smoothingTimeConstant = 0.2;
    sourceNode.connect(analyserNode);

    this.stream = stream;
    this.audioContext = audioContext;
    this.sourceNode = sourceNode;
    this.analyserNode = analyserNode;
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
  }

  public async stop(): Promise<void> {
    this.runToken += 1;
    this.running = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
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

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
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
  private sampleRate = 48000;
  private startLatencyMs = 0;
  private recording = false;
  private onLevels: ((levels: VuLevels) => void) | null = null;
  private firstFrameResolve: ((result: { firstFrameTimestampMs: number }) => void) | null = null;
  private firstFrameTimeout: ReturnType<typeof setTimeout> | null = null;
  private captureArmedMs = 0;
  private lastVuEmitMs = 0;
  private vuWindowSumSq = 0;
  private vuWindowSamples = 0;
  private vuWindowPeak = 0;

  public isRecording(): boolean {
    return this.recording;
  }

  public getElapsedSec(): number {
    return this.sampleRate > 0 ? this.totalSamples / this.sampleRate : 0;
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
    this.startLatencyMs = 0;
    this.lastVuEmitMs = 0;
    this.vuWindowSumSq = 0;
    this.vuWindowSamples = 0;
    this.vuWindowPeak = 0;
    this.onLevels = onLevels ?? null;

    const stream = await openMicStream(options);
    const audioContext = new AudioContext();
    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    this.stream = stream;
    this.audioContext = audioContext;
    this.sampleRate = audioContext.sampleRate;

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(audioContext.destination);

    this.sourceNode = sourceNode;
    this.silentGain = silentGain;
    this.recording = true;
    this.captureArmedMs = performance.now();

    const firstFramePromise = new Promise<{ firstFrameTimestampMs: number }>((resolve) => {
      this.firstFrameResolve = resolve;
      this.firstFrameTimeout = setTimeout(() => {
        this.resolveFirstFrame(performance.now());
      }, 2000);
    });

    const attachedWorklet = await this.tryAttachWorklet(audioContext, sourceNode, silentGain);
    if (!attachedWorklet) {
      this.attachScriptProcessor(audioContext, sourceNode, silentGain);
    }

    return firstFramePromise;
  }

  public async stop(): Promise<RecordedAudio> {
    this.recording = false;

    if (this.firstFrameTimeout !== null) {
      clearTimeout(this.firstFrameTimeout);
      this.firstFrameTimeout = null;
    }

    if (this.firstFrameResolve) {
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve({ firstFrameTimestampMs: performance.now() });
    }

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
      }
      this.workletNode = null;
    }

    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      try {
        this.scriptNode.disconnect();
      } catch {
      }
      this.scriptNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
      }
      this.sourceNode = null;
    }

    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
      }
      this.silentGain = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => undefined);
      }
    }

    const samples = new Float32Array(this.totalSamples);
    let offset = 0;
    for (const chunk of this.chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }

    this.chunks = [];
    this.totalSamples = 0;
    this.onLevels = null;

    const durationSec = this.sampleRate > 0 ? samples.length / this.sampleRate : 0;

    return {
      samples,
      sampleRate: this.sampleRate,
      durationSec,
      startLatencyMs: this.startLatencyMs,
    };
  }

  private resolveFirstFrame(timestampMs: number): void {
    if (this.firstFrameTimeout !== null) {
      clearTimeout(this.firstFrameTimeout);
      this.firstFrameTimeout = null;
    }

    if (this.firstFrameResolve) {
      this.startLatencyMs = Math.max(0, timestampMs - this.captureArmedMs);
      const resolve = this.firstFrameResolve;
      this.firstFrameResolve = null;
      resolve({ firstFrameTimestampMs: timestampMs });
    }
  }

  private handleChunk(chunk: Float32Array): void {
    if (!this.recording || chunk.length === 0) {
      return;
    }

    if (this.firstFrameResolve) {
      this.resolveFirstFrame(performance.now());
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
      if (now - this.lastVuEmitMs >= 33) {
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

  private async tryAttachWorklet(
    audioContext: AudioContext,
    sourceNode: MediaStreamAudioSourceNode,
    silentGain: GainNode
  ): Promise<boolean> {
    if (!audioContext.audioWorklet || typeof AudioWorkletNode === "undefined") {
      return false;
    }

    const blob = new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);

    try {
      await audioContext.audioWorklet.addModule(blobUrl);
      const workletNode = new AudioWorkletNode(audioContext, PCM_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });

      workletNode.port.onmessage = (event: MessageEvent<unknown>): void => {
        if (event.data instanceof Float32Array) {
          this.handleChunk(event.data);
        }
      };

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      this.workletNode = workletNode;
      return true;
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private attachScriptProcessor(
    audioContext: AudioContext,
    sourceNode: MediaStreamAudioSourceNode,
    silentGain: GainNode
  ): void {
    const scriptNode = audioContext.createScriptProcessor(2048, 1, 1);
    scriptNode.onaudioprocess = (event: AudioProcessingEvent): void => {
      const channel = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(channel.length);
      copy.set(channel);
      this.handleChunk(copy);
    };

    sourceNode.connect(scriptNode);
    scriptNode.connect(silentGain);
    this.scriptNode = scriptNode;
  }
}
