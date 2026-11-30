import { readFile, stat } from "node:fs/promises";

export const MAX_VOICE_DURATION_SECONDS = 60;
export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const VOICE_SAMPLE_RATE = 16_000;
const VOICE_CHANNELS = 1;
const VOICE_BITS_PER_SAMPLE = 16;
const VOICE_BYTES_PER_SECOND = VOICE_SAMPLE_RATE * VOICE_CHANNELS * (VOICE_BITS_PER_SAMPLE / 8);

export class VoiceRecordingError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export function validateVoiceWav(buffer: Buffer) {
  if (buffer.length < 44 || buffer.length > MAX_VOICE_BYTES) {
    throw new VoiceRecordingError("Voice recordings must be non-empty and no longer than 60 seconds.", 413);
  }
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new VoiceRecordingError("Voice messages must be recorded as PCM WAV audio.", 415);
  }
  if (buffer.readUInt32LE(4) + 8 !== buffer.length) {
    throw new VoiceRecordingError("The voice recording is incomplete or malformed.", 400);
  }

  let format: { audioFormat: number; channels: number; sampleRate: number; byteRate: number; blockAlign: number; bitsPerSample: number } | null = null;
  let dataSize: number | null = null;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const chunkEnd = chunkDataStart + chunkSize;
    if (chunkEnd > buffer.length) {
      throw new VoiceRecordingError("The voice recording is incomplete or malformed.", 400);
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) throw new VoiceRecordingError("The voice recording format is invalid.", 400);
      format = {
        audioFormat: buffer.readUInt16LE(chunkDataStart),
        channels: buffer.readUInt16LE(chunkDataStart + 2),
        sampleRate: buffer.readUInt32LE(chunkDataStart + 4),
        byteRate: buffer.readUInt32LE(chunkDataStart + 8),
        blockAlign: buffer.readUInt16LE(chunkDataStart + 12),
        bitsPerSample: buffer.readUInt16LE(chunkDataStart + 14),
      };
    } else if (chunkId === "data") {
      dataSize = chunkSize;
      break;
    }

    offset = chunkEnd + (chunkSize % 2);
  }

  if (
    !format ||
    format.audioFormat !== 1 ||
    format.channels !== VOICE_CHANNELS ||
    format.sampleRate !== VOICE_SAMPLE_RATE ||
    format.byteRate !== VOICE_BYTES_PER_SECOND ||
    format.blockAlign !== VOICE_CHANNELS * (VOICE_BITS_PER_SAMPLE / 8) ||
    format.bitsPerSample !== VOICE_BITS_PER_SAMPLE ||
    !dataSize ||
    dataSize % format.blockAlign !== 0 ||
    dataSize > VOICE_BYTES_PER_SECOND * MAX_VOICE_DURATION_SECONDS
  ) {
    throw new VoiceRecordingError("Voice messages must be mono 16 kHz PCM and no longer than 60 seconds.", 415);
  }

  return {
    contentType: "audio/wav",
    extension: "wav",
    sizeBytes: buffer.length,
    durationSeconds: dataSize / VOICE_BYTES_PER_SECOND,
  };
}

export async function inspectVoiceRecording(filePath: string) {
  const [buffer, file] = await Promise.all([readFile(filePath), stat(filePath)]);
  if (file.size !== buffer.length) {
    throw new VoiceRecordingError("The voice recording changed while being checked.", 400);
  }
  return validateVoiceWav(buffer);
}
