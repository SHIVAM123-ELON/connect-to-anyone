import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectMediaFile, MediaStorageError } from "./media-storage.js";

async function withTempFile(bytes: Buffer, run: (filePath: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "connect-media-test-"));
  const filePath = path.join(directory, "upload.bin");
  try {
    await writeFile(filePath, bytes);
    await run(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const pngSignature = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);

test("recognizes an image from its file signature instead of its extension", async () => {
  await withTempFile(pngSignature, async (filePath) => {
    const result = await inspectMediaFile(filePath);
    assert.equal(result.contentType, "image/png");
    assert.equal(result.extension, "png");
    assert.equal(result.mediaType, "IMAGE");
  });
});

test("rejects unsupported content even when the file is non-empty", async () => {
  await withTempFile(Buffer.from("<script>alert(1)</script>"), async (filePath) => {
    await assert.rejects(
      inspectMediaFile(filePath),
      (error: unknown) => error instanceof MediaStorageError && error.statusCode === 415,
    );
  });
});

test("rejects images above the configured size limit", async () => {
  const oversizedPng = Buffer.alloc(10 * 1024 * 1024 + 1);
  pngSignature.copy(oversizedPng);
  await withTempFile(oversizedPng, async (filePath) => {
    await assert.rejects(
      inspectMediaFile(filePath),
      (error: unknown) => error instanceof MediaStorageError && error.statusCode === 413,
    );
  });
});

test("rejects empty uploads with a client error", async () => {
  await withTempFile(Buffer.alloc(0), async (filePath) => {
    await assert.rejects(
      inspectMediaFile(filePath),
      (error: unknown) => error instanceof MediaStorageError && error.statusCode === 400,
    );
  });
});
