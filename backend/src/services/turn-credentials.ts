import { createHmac } from "node:crypto";

export type RtcIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export class TurnConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TurnConfigurationError";
  }
}

export function createIceServers(
  userId: string,
  configuration: { urls?: string; sharedSecret?: string; now?: number },
): RtcIceServer[] {
  const urls = configuration.urls?.split(",").map((url) => url.trim()).filter(Boolean) ?? [];
  if (urls.length === 0) return [{ urls: "stun:stun.l.google.com:19302" }];
  if (!configuration.sharedSecret) {
    throw new TurnConfigurationError("TURN_SHARED_SECRET is required when TURN_URLS is configured.");
  }
  if (urls.some((url) => !/^turns?:/i.test(url))) {
    throw new TurnConfigurationError("TURN_URLS must contain only turn: or turns: URLs.");
  }

  const expiry = Math.floor((configuration.now ?? Date.now()) / 1000) + 3600;
  const username = `${expiry}:${userId}`;
  const credential = createHmac("sha1", configuration.sharedSecret).update(username).digest("base64");
  return [
    { urls: "stun:stun.l.google.com:19302" },
    { urls, username, credential },
  ];
}
