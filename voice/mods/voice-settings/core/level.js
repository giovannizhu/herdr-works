// The level meter's reading. The recorder writes, next to each recording, an envelope of it: the
// loudness of every 20 ms (50 per second) as signed 16-bit little-endian samples (ffmpeg
// `aeval=abs(val(0)),aresample=50`). The meter shows the last LEVEL_SAMPLES of it on a decibel scale.

export const ENVELOPE_RATE = 50;
const LEVEL_SAMPLES = 3;
// Decibels below full scale that read as an empty meter and as a full one.
const FLOOR_DB = -60;
const CEILING_DB = -10;

/** @param {Uint8Array | null} bytes the envelope file so far */
export function levelFromEnvelope(bytes) {
  const count = Math.floor((bytes?.length ?? 0) / 2);
  if (count === 0) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const from = Math.max(0, count - LEVEL_SAMPLES);
  let sum = 0;
  for (let i = from; i < count; i += 1) sum += Math.max(0, view.getInt16(i * 2, true));
  const mean = sum / (count - from);
  if (mean <= 0) return 0;
  const db = 20 * Math.log10(mean / 32768);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
}
