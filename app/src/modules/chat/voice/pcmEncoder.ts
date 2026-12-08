/**
 * Pure audio DSP and transcript merging helpers for voice-to-text dictation.
 * Kept free of DOM/AudioContext globals so they can be unit tested directly.
 */

const CJK_OR_PUNCTUATION_START = /^[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef.,!?;:，。！？；：、）】》」』]/;
const CJK_OR_SPACE_END = /[\s\u3000-\u9fff\uf900-\ufaff（【《「『]$/;

/** Linearly resamples mono Float32 PCM samples from `fromRate` to `toRate`. */
export function downsampleFloat32(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (input.length === 0 || fromRate <= 0 || toRate <= 0 || fromRate === toRate) {
    return input;
  }

  const ratio = fromRate / toRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outputLength);

  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio;
    const lower = Math.floor(position);
    const upper = Math.min(input.length - 1, lower + 1);
    const weight = position - lower;
    output[i] = input[lower] * (1 - weight) + input[upper] * weight;
  }

  return output;
}

/** Converts clamped Float32 [-1, 1] audio samples to signed 16-bit PCM. */
export function float32ToInt16(samples: Float32Array): Int16Array {
  const output = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    output[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return output;
}

/** Computes root-mean-square amplitude in [0, 1] for VAD and volume level meters. */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i];
    sumSquares += value * value;
  }
  return Math.sqrt(sumSquares / samples.length);
}

/** Encodes one or more mono Int16 PCM buffers into a standard RIFF/WAVE Blob. */
export function encodeWavPcm16(chunks: readonly Int16Array[], sampleRate: number): Blob {
  let totalSamples = 0;
  for (const chunk of chunks) {
    totalSamples += chunk.length;
  }

  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM format chunk length
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Joins two transcript segments with natural spacing for Latin vs CJK text. */
export function joinTranscriptSegments(left: string, right: string): string {
  const trimmedRight = right.trim();
  if (!trimmedRight) return left;
  if (!left) return trimmedRight;
  if (CJK_OR_SPACE_END.test(left) || CJK_OR_PUNCTUATION_START.test(trimmedRight)) {
    return `${left}${trimmedRight}`;
  }
  return `${left} ${trimmedRight}`;
}

/** Merges pre-existing composer text, finalized spoken chunks, and live interim delta. */
export function mergeTranscriptText(
  baseText: string,
  committedText: string,
  interimText = '',
): string {
  const spoken = joinTranscriptSegments(committedText.trim(), interimText.trim());
  if (!spoken) return baseText;
  if (!baseText) return spoken;
  if (/\s$/.test(baseText)) {
    return `${baseText}${spoken}`;
  }
  return joinTranscriptSegments(baseText, spoken);
}
