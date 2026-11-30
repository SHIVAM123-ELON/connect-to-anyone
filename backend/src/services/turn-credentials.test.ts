import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createIceServers, TurnConfigurationError } from "./turn-credentials.js";

test("uses a STUN server when TURN is not configured", () => {
  assert.deepEqual(createIceServers("user-1", {}), [
    { urls: "stun:stun.l.google.com:19302" },
  ]);
});

test("creates one-hour, user-bound TURN credentials", () => {
  const now = 1_800_000_000_000;
  const [stun, turn] = createIceServers("user-1", {
    urls: "turn:turn.example.com:3478, turns:turn.example.com:5349",
    sharedSecret: "private-server-secret",
    now,
  });
  const username = `${Math.floor(now / 1000) + 3600}:user-1`;
  assert.deepEqual(stun, { urls: "stun:stun.l.google.com:19302" });
  assert.deepEqual(turn, {
    urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
    username,
    credential: createHmac("sha1", "private-server-secret").update(username).digest("base64"),
  });
});

test("rejects TURN URLs without the shared secret", () => {
  assert.throws(
    () => createIceServers("user-1", { urls: "turn:turn.example.com:3478" }),
    TurnConfigurationError,
  );
});

test("rejects non-TURN URLs in TURN configuration", () => {
  assert.throws(
    () => createIceServers("user-1", {
      urls: "stun:stun.example.com:3478",
      sharedSecret: "private-server-secret",
    }),
    TurnConfigurationError,
  );
});
