function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function floatToInt16(sample: number): number {
  const finite = Number.isFinite(sample) ? sample : 0;
  const clamped = Math.max(-1, Math.min(1, finite));
  const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function writeWavHeader(
  view: DataView,
  sampleRate: number,
  numChannels: number,
  dataByteLength: number
): void {
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);
}

export function encodeMonoWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeWavHeader(view, sampleRate, 1, dataByteLength);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(offset, floatToInt16(samples[i]), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const frameCount = Math.max(left.length, right.length);
  const dataByteLength = frameCount * 4;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeWavHeader(view, sampleRate, 2, dataByteLength);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    const l = i < left.length ? left[i] : 0;
    const r = i < right.length ? right[i] : 0;
    view.setInt16(offset, floatToInt16(l), true);
    view.setInt16(offset + 2, floatToInt16(r), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }

  const chunkSize = 24576;
  const encodedParts: string[] = [];

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length);
    const subParts: string[] = [];
    const subChunkSize = 4096;

    for (let i = offset; i < end; i += subChunkSize) {
      const subEnd = Math.min(i + subChunkSize, end);
      let s = "";
      for (let j = i; j < subEnd; j++) {
        s += String.fromCharCode(bytes[j]);
      }
      subParts.push(s);
    }

    encodedParts.push(btoa(subParts.join("")));
  }

  return encodedParts.join("");
}

export function base64ToUint8(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }

  const remainder = cleaned.length % 4;
  const padded = remainder === 0 ? cleaned : cleaned + "=".repeat(4 - remainder);
  const paddingBytes = padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0;
  const totalBytes = (padded.length / 4) * 3 - paddingBytes;
  const output = new Uint8Array(totalBytes);

  const chunkChars = 32768;
  let writeOffset = 0;

  for (let i = 0; i < padded.length; i += chunkChars) {
    const slice = padded.slice(i, Math.min(i + chunkChars, padded.length));
    const binary = atob(slice);
    for (let j = 0; j < binary.length; j++) {
      output[writeOffset++] = binary.charCodeAt(j);
    }
  }

  return output;
}
