import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { fileTypeFromFile } from "file-type";

const allowedTypes = {
  "image/jpeg": { extension: "jpg", mediaType: "IMAGE" as const, maxBytes: 10 * 1024 * 1024 },
  "image/png": { extension: "png", mediaType: "IMAGE" as const, maxBytes: 10 * 1024 * 1024 },
  "video/mp4": { extension: "mp4", mediaType: "VIDEO" as const, maxBytes: 100 * 1024 * 1024 },
  "video/webm": { extension: "webm", mediaType: "VIDEO" as const, maxBytes: 100 * 1024 * 1024 },
};

export class MediaStorageError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export async function inspectMediaFile(filePath: string) {
  const [detected, file] = await Promise.all([fileTypeFromFile(filePath), stat(filePath)]);
  if (file.size === 0) {
    throw new MediaStorageError("The uploaded file is empty.", 400);
  }
  const type = detected ? allowedTypes[detected.mime as keyof typeof allowedTypes] : undefined;
  if (!detected || !type) throw new MediaStorageError("Only JPEG, PNG, MP4, and WebM files are supported.", 415);
  if (file.size > type.maxBytes) {
    throw new MediaStorageError(type.mediaType === "IMAGE" ? "Images must be 10 MB or smaller." : "Videos must be 100 MB or smaller.", 413);
  }
  return { ...type, contentType: detected.mime, sizeBytes: file.size };
}

export async function createVideoThumbnail(videoPath: string) {
  const thumbnailPath = path.join(os.tmpdir(), `${randomUUID()}.jpg`);
  const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
  try {
    await new Promise<void>((resolve, reject) => {
      const process = spawn(ffmpegPath, [
        "-hide_banner",
        "-loglevel", "error",
        "-ss", "0.5",
        "-i", videoPath,
        "-frames:v", "1",
        "-vf", "scale=640:-2",
        "-y", thumbnailPath,
      ], { stdio: "ignore" });
      const timer = setTimeout(() => process.kill("SIGKILL"), 30_000);
      process.once("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (error.code === "ENOENT") {
          reject(new MediaStorageError("FFmpeg is required to create video thumbnails. Configure FFMPEG_PATH.", 503));
        } else {
          reject(error);
        }
      });
      process.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new MediaStorageError("Could not process this video. Check that the file is a supported MP4 or WebM.", 400));
      });
    });
    const thumbnail = await fileTypeFromFile(thumbnailPath);
    if (thumbnail?.mime !== "image/jpeg") {
      throw new MediaStorageError("Video thumbnail generation did not produce a valid image.", 422);
    }
    return thumbnailPath;
  } catch (error) {
    try {
      await unlink(thumbnailPath);
    } catch (cleanupError) {
      if (!(cleanupError instanceof Error && "code" in cleanupError && cleanupError.code === "ENOENT")) {
        console.error("Could not remove a failed video thumbnail:", cleanupError);
      }
    }
    throw error;
  }
}

function storageConfiguration() {
  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new MediaStorageError("Cloudflare R2 storage is not configured.", 503);
  }
  let endpointUrl: URL;
  try {
    endpointUrl = new URL(endpoint);
  } catch {
    throw new MediaStorageError("R2_ENDPOINT must be a valid HTTPS URL.", 503);
  }
  if (
    endpointUrl.protocol !== "https:" ||
    !endpointUrl.hostname.endsWith(".r2.cloudflarestorage.com") ||
    endpointUrl.username ||
    endpointUrl.password ||
    endpointUrl.search ||
    endpointUrl.hash
  ) {
    throw new MediaStorageError("R2_ENDPOINT must be a standard HTTPS Cloudflare R2 endpoint.", 503);
  }
  return {
    client: new S3Client({
      region: "auto",
      endpoint: endpointUrl.toString(),
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    }),
    bucket,
  };
}

export async function storeMediaObjects(filePath: string, extension: string, contentType: string, thumbnailPath?: string) {
  const config = storageConfiguration();
  const objectKey = `media/${randomUUID()}.${extension}`;
  const thumbnailKey = thumbnailPath ? `media/${randomUUID()}.jpg` : undefined;
  const uploadedKeys: string[] = [];
  try {
    const file = await stat(filePath);
    await config.client.send(new PutObjectCommand({
      Bucket: config.bucket,
      Key: objectKey,
      Body: createReadStream(filePath),
      ContentLength: file.size,
      ContentType: contentType,
      ContentDisposition: "inline",
      CacheControl: "private, max-age=300",
    }));
    uploadedKeys.push(objectKey);
    if (thumbnailPath && thumbnailKey) {
      const thumbnail = await stat(thumbnailPath);
      await config.client.send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: thumbnailKey,
        Body: createReadStream(thumbnailPath),
        ContentLength: thumbnail.size,
        ContentType: "image/jpeg",
        ContentDisposition: "inline",
        CacheControl: "private, max-age=300",
      }));
      uploadedKeys.push(thumbnailKey);
    }
  } catch (error) {
    for (const key of uploadedKeys) {
      try {
        await config.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      } catch (cleanupError) {
        console.error("Could not clean up an incomplete media upload:", cleanupError);
      }
    }
    throw error;
  }
  return { objectKey, thumbnailKey };
}

export async function getSignedMediaUrl(objectKey: string) {
  const config = storageConfiguration();
  return getSignedUrl(config.client, new GetObjectCommand({
    Bucket: config.bucket,
    Key: objectKey,
    ResponseCacheControl: "private, max-age=300",
    ResponseContentDisposition: "inline",
  }), { expiresIn: 300 });
}

export async function deleteMediaObjects(objectKey: string, thumbnailKey?: string | null) {
  const config = storageConfiguration();
  const keys = [objectKey, ...(thumbnailKey ? [thumbnailKey] : [])];
  for (const key of keys) {
    await config.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
  }
}
