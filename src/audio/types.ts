export interface MicOptions {
  deviceId?: string;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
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
}

export interface MixRenderResult {
  wavBytes: Uint8Array;
  wavBase64: string;
  durationSec: number;
  peakLevel: number;
}
