class KabinPcmRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.hasInput = false;
    this.stopped = false;
    this.batchSize = 2048;
    this.batch = new Float32Array(this.batchSize);
    this.writeOffset = 0;
    const rate =
      typeof sampleRate === "number" && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48000;
    this.rampSamples = Math.max(1, Math.round(rate * 0.005));
    this.muted = false;
    this.gain = 1;
    this.rampStartGain = 1;
    this.rampTargetGain = 1;
    this.rampStep = 0;
    this.rampTotal = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg === "flush" || (msg && typeof msg === "object" && msg.type === "flush")) {
        if (this.writeOffset > 0) {
          const tail = this.batch.slice(0, this.writeOffset);
          this.writeOffset = 0;
          this.batch.fill(0);
          this.port.postMessage({ type: "pcm", buffer: tail.buffer }, [tail.buffer]);
        } else {
          this.writeOffset = 0;
          this.batch.fill(0);
        }
        this.stopped = true;
        this.port.postMessage({ type: "flushed" });
        return;
      }
      if (msg && typeof msg === "object" && msg.type === "mark-sync") {
        if (this.writeOffset > 0) {
          const tail = this.batch.slice(0, this.writeOffset);
          this.writeOffset = 0;
          this.batch.fill(0);
          this.port.postMessage({ type: "pcm", buffer: tail.buffer }, [tail.buffer]);
        }
        this.port.postMessage({ type: "sync-ack", syncId: msg.syncId });
        return;
      }
      if (msg && typeof msg === "object" && msg.type === "mute") {
        this.setMuted(msg.muted);
      }
    };
  }

  setMuted(muted) {
    const nextMuted = Boolean(muted);
    if (nextMuted === this.muted) {
      return;
    }
    this.muted = nextMuted;
    this.rampStartGain = this.gain;
    this.rampTargetGain = nextMuted ? 0 : 1;
    this.rampStep = 0;
    this.rampTotal = this.rampSamples;
  }

  nextGain() {
    if (this.rampTotal > 0 && this.rampStep < this.rampTotal) {
      this.rampStep += 1;
      const t = this.rampStep / this.rampTotal;
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
      this.gain = this.rampStartGain + (this.rampTargetGain - this.rampStartGain) * eased;
      if (this.rampStep >= this.rampTotal) {
        this.gain = this.rampTargetGain;
        this.rampTotal = 0;
      }
    }
    return this.gain;
  }

  flushBatch() {
    const filled = this.batch;
    this.batch = new Float32Array(this.batchSize);
    this.writeOffset = 0;
    this.port.postMessage({ type: "pcm", buffer: filled.buffer }, [filled.buffer]);
  }

  process(inputs, outputs) {
    if (this.stopped) {
      return false;
    }
    const input = inputs[0];
    const output = outputs[0];
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      this.hasInput = true;
      const frameCount = input[0].length;
      const channelCount = input.length;
      if (channelCount === 1) {
        const ch0 = input[0];
        if (this.rampTotal === 0 && this.gain === 1) {
          let srcOffset = 0;
          while (srcOffset < frameCount) {
            const space = this.batchSize - this.writeOffset;
            const copyCount = Math.min(space, frameCount - srcOffset);
            this.batch.set(ch0.subarray(srcOffset, srcOffset + copyCount), this.writeOffset);
            this.writeOffset += copyCount;
            srcOffset += copyCount;
            if (this.writeOffset >= this.batchSize) {
              this.flushBatch();
            }
          }
        } else if (this.rampTotal === 0 && this.gain === 0) {
          let remaining = frameCount;
          while (remaining > 0) {
            const space = this.batchSize - this.writeOffset;
            const fillCount = Math.min(space, remaining);
            this.writeOffset += fillCount;
            remaining -= fillCount;
            if (this.writeOffset >= this.batchSize) {
              this.flushBatch();
            }
          }
        } else {
          for (let i = 0; i < frameCount; i++) {
            this.batch[this.writeOffset++] = ch0[i] * this.nextGain();
            if (this.writeOffset >= this.batchSize) {
              this.flushBatch();
            }
          }
        }
      } else {
        const scale = 1 / channelCount;
        for (let i = 0; i < frameCount; i++) {
          let sum = 0;
          for (let ch = 0; ch < channelCount; ch++) {
            const chData = input[ch];
            if (chData) {
              sum += chData[i];
            }
          }
          this.batch[this.writeOffset++] = sum * scale * this.nextGain();
          if (this.writeOffset >= this.batchSize) {
            this.flushBatch();
          }
        }
      }
    } else if (this.hasInput && output && output.length > 0 && output[0] && output[0].length > 0) {
      let remaining = output[0].length;
      while (remaining > 0) {
        if (this.rampTotal > 0) {
          this.nextGain();
        }
        const space = this.batchSize - this.writeOffset;
        const fillCount = this.rampTotal > 0 ? 1 : Math.min(space, remaining);
        this.writeOffset += fillCount;
        remaining -= fillCount;
        if (this.writeOffset >= this.batchSize) {
          this.flushBatch();
        }
      }
    }
    if (output) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
    }
    return !this.stopped;
  }
}

registerProcessor("kabin-pcm-recorder-processor", KabinPcmRecorderProcessor);
