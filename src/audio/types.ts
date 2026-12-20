export interface MicOptions {
  deviceId?: string;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
  monitorOutput?: boolean;
  externalContext?: AudioContext;
}

export interface AppliedMicConstraints {
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  noiseSuppression?: boolean;
  deviceLabel?: string;
}

export interface VuLevels {
  rms: number;
  peak: number;
  clipping: boolean;
}

export type VuLevelsListener = (levels: VuLevels) => void;

export interface RecordedAudio {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  startLatencyMs: number;
  peakLevel: number;
  rmsLevel: number;
  isSilent: boolean;
  captureEngine: "worklet" | "script-processor";
  recommendedSyncOffsetMs?: number;
  roundTripLatencyMs?: number;
}

export interface MonoWavRenderResult {
  wavBytes: Uint8Array;
  wavBase64: string;
}

export interface MixRenderResult {
  wavBytes: Uint8Array;
  wavBase64: string;
  durationSec: number;
  peakLevel: number;
}

export interface AudioWorkerOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
