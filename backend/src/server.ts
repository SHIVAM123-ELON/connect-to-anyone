import "dotenv/config";
import http from "node:http";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import {
  contentSecurityPolicy,
  crossOriginOpenerPolicy,
  crossOriginResourcePolicy,
  hidePoweredBy,
  originAgentCluster,
  referrerPolicy,
  strictTransportSecurity,
  xContentTypeOptions,
  xDnsPrefetchControl,
  xDownloadOptions,
  xFrameOptions,
  xPermittedCrossDomainPolicies,
  xssFilter,
} from "helmet";
import multer from "multer";
import { Redis } from "ioredis";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { ZodError } from "zod";
import { createApp } from "./web.js";
import { attachSocketServer } from "./realtime.js";
import { prisma } from "./db.js";
import { MediaStorageError } from "./services/media-storage.js";
import { VoiceRecordingError } from "./services/voice-storage.js";

const port = Number(process.env.PORT ?? 4000);
const origin = process.env.FRONTEND_ORIGIN ?? "http://localhost:5173";
const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: { origin, methods: ["GET", "POST"] },
});
const redisClients: InstanceType<typeof Redis>[] = [];

app.use(
  contentSecurityPolicy(),
  crossOriginOpenerPolicy(),
  crossOriginResourcePolicy(),
  originAgentCluster(),
  referrerPolicy(),
  strictTransportSecurity(),
  xContentTypeOptions(),
  xDnsPrefetchControl(),
  xDownloadOptions(),
  xFrameOptions(),
  xPermittedCrossDomainPolicies(),
  hidePoweredBy(),
  xssFilter(),
);
app.use(cors({ origin, credentials: false }));
app.use(express.json({ limit: "64kb" }));
app.use("/api/auth", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  skip: (req) => ["/guest", "/me", "/logout"].includes(req.path),
}));
app.use("/api/auth/guest", rateLimit({ windowMs: 60 * 60 * 1000, limit: 60 }));
app.use("/api/auth/password/forgot", rateLimit({ windowMs: 60 * 60 * 1000, limit: 5 }));
app.use("/api/auth/password/reset", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));
app.use("/api/reports", rateLimit({ windowMs: 60 * 60 * 1000, limit: 10 }));
app.use("/api/rtc/ice-servers", rateLimit({ windowMs: 60 * 60 * 1000, limit: 30 }));
app.use("/api", createApp(io));

const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ZodError) {
    res.status(400).json({ error: "Invalid request.", details: error.issues });
    return;
  }
  if (error instanceof MediaStorageError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof VoiceRecordingError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof multer.MulterError) {
    const tooLarge = error.code === "LIMIT_FILE_SIZE";
    res.status(tooLarge ? 413 : 400).json({
      error: tooLarge && _req.path.endsWith("/voice")
        ? "Voice messages must be no longer than 60 seconds."
        : tooLarge
          ? "Videos must be 100 MB or smaller."
          : "Invalid media upload request.",
    });
    return;
  }
  if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
    res.status(409).json({ error: "Email or username is already in use." });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "An unexpected server error occurred." });
};
app.use(errors);

async function startServer() {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    const publisher = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: null });
    const subscriber = publisher.duplicate();
    publisher.on("error", () => console.error("Redis publisher connection error."));
    subscriber.on("error", () => console.error("Redis subscriber connection error."));
    redisClients.push(publisher, subscriber);
    try {
      await Promise.all([publisher.connect(), subscriber.connect()]);
    } catch (error) {
      publisher.disconnect();
      subscriber.disconnect();
      console.error("Redis is configured but unavailable; refusing to start without cross-instance Socket.IO.");
      throw error;
    }
    io.adapter(createAdapter(publisher, subscriber));
    console.log("Socket.IO Redis adapter enabled.");
  } else {
    console.warn("REDIS_URL is unset; Socket.IO is running in single-instance mode.");
  }

  attachSocketServer(io);
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });
  console.log(`Connect to Anyone API listening on http://localhost:${port}`);
}

async function shutdown() {
  io.close();
  await Promise.all(redisClients.map(async (client) => {
    if (client.status === "ready" || client.status === "connect") await client.quit();
    else client.disconnect();
  }));
  await prisma.$disconnect();
  httpServer.close();
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
void startServer().catch(async (error: unknown) => {
  console.error("API startup failed.", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
  await Promise.all(redisClients.map(async (client) => {
    if (client.status === "ready" || client.status === "connect") await client.quit();
    else client.disconnect();
  }));
  await prisma.$disconnect();
});
