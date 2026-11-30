import assert from "node:assert/strict";
import test from "node:test";
import { MAX_VOICE_DURATION_SECONDS, MAX_VOICE_BYTES, VoiceRecordingError, validateVoiceWav } from "./voice-storage.js";

function createWav(dataSize: number, overrides: Partial<{ channels: number; sampleRate: number; bitsPerSample: number }> = {}) {
  const paddedDataSize = dataSize + (dataSize % 2);
  const buffer = Buffer.alloc(44 + paddedDataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  const channels = overrides.channels ?? 1;
  const sampleRate = overrides.sampleRate ?? 16_000;
  const bitsPerSample = overrides.bitsPerSample ?? 16;
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bitsPerSample / 8, 28);
  buffer.writeUInt16LE(channels * bitsPerSample / 8, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

test("accepts a correctly encoded mono 16 kHz PCM voice recording", () => {
  const result = validateVoiceWav(createWav(32_000));
  assert.equal(result.contentType, "audio/wav");
  assert.equal(result.durationSeconds, 1);
});

test("rejects media without a WAV audio signature", () => {
  assert.throws(() => validateVoiceWav(Buffer.from("not audio")), VoiceRecordingError);
});

test("rejects stereo or unsupported sample rates", () => {
  assert.throws(() => validateVoiceWav(createWav(32_000, { channels: 2 })), VoiceRecordingError);
  assert.throws(() => validateVoiceWav(createWav(32_000, { sampleRate: 44_100 })), VoiceRecordingError);
});

test("rejects recordings longer than 60 seconds or exceeding the upload limit", () => {
  assert.throws(() => validateVoiceWav(createWav(16_000 * 2 * (MAX_VOICE_DURATION_SECONDS + 1))), VoiceRecordingError);
  assert.throws(() => validateVoiceWav(Buffer.alloc(MAX_VOICE_BYTES + 1)), VoiceRecordingError);
});

test("rejects truncated or inconsistent WAV data", () => {
  const truncated = createWav(32_000);
  truncated.writeUInt32LE(truncated.length + 10, 4);
  assert.throws(() => validateVoiceWav(truncated), VoiceRecordingError);
});
