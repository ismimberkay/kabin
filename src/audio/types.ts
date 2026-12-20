export interface MicOptions {
  deviceId?: string;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
  monitorOutput?: boolean;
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

export interface RecordedAudio {
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
  startLatencyMs: number;
  peakLevel: number;
  rmsLevel: number;
  isSilent: boolean;
  captureEngine: "worklet" | "script-processor";
}

export interface MixRenderResult {
  wavBytes: Uint8Array;
  wavBase64: string;
  durationSec: number;
  peakLevel: number;
}
