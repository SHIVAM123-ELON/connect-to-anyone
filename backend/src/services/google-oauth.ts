import { randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import type { Request, Response } from "express";
import { prisma } from "../db.js";
import { hashIdentifier } from "../auth.js";

const stateCookie = "connect_google_state";
const callbackPath = "/api/auth/google/callback";

export class GoogleOAuthError extends Error {}

function googleConfiguration() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const callbackUrl = process.env.GOOGLE_CALLBACK_URL;
  if (!clientId || !clientSecret || !callbackUrl) {
    throw new GoogleOAuthError("Google OAuth is not configured.");
  }
  return { clientId, clientSecret, callbackUrl };
}

function readCookie(req: Request, name: string) {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const pair of header.split(";")) {
    const [key, ...valueParts] = pair.trim().split("=");
    if (key === name) return valueParts.join("=");
  }
  return undefined;
}

function setStateCookie(res: Response, value: string) {
  res.cookie(stateCookie, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: callbackPath,
    maxAge: 10 * 60 * 1000,
  });
}

export function clearStateCookie(res: Response) {
  res.clearCookie(stateCookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: callbackPath,
  });
}

export async function beginGoogleOAuth(res: Response) {
  const { clientId, callbackUrl } = googleConfiguration();
  const state = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await prisma.oAuthState.create({ data: { id: hashIdentifier(state), expiresAt } });
  setStateCookie(res, state);

  const authorizeUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", callbackUrl);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", "openid email profile");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("prompt", "select_account");
  return authorizeUrl.toString();
}

function createUsername(email: string) {
  const localPart = email.split("@")[0] ?? "";
  const base = localPart.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^_+|_+$/g, "").slice(0, 17);
  return `${base.length >= 3 ? base : "member"}_${randomBytes(3).toString("hex")}`;
}

export async function finishGoogleOAuth(req: Request, res: Response) {
  const { clientId, clientSecret, callbackUrl } = googleConfiguration();
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const cookieState = readCookie(req, stateCookie) ?? "";
  clearStateCookie(res);
  if (!state || !cookieState || state !== cookieState) {
    throw new GoogleOAuthError("Google OAuth state validation failed.");
  }

  const now = new Date();
  const claimed = await prisma.oAuthState.updateMany({
    where: { id: hashIdentifier(state), consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (claimed.count !== 1) throw new GoogleOAuthError("Google OAuth state has expired or was already used.");

  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!code) throw new GoogleOAuthError("Google did not return an authorization code.");
  const client = new OAuth2Client(clientId, clientSecret, callbackUrl);
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) throw new GoogleOAuthError("Google did not return a verified identity.");
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
  const identity = ticket.getPayload();
  if (!identity?.sub || !identity.email || identity.email_verified !== true) {
    throw new GoogleOAuthError("Google account email is not verified.");
  }

  const linkedAccount = await prisma.oAuthAccount.findUnique({
    where: {
      provider_providerAccountId: {
        provider: "GOOGLE",
        providerAccountId: identity.sub,
      },
    },
    select: { user: { select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true } } },
  });
  let user = linkedAccount?.user;
  let accountLinked = Boolean(linkedAccount);
  if (!user) {
    user = (await prisma.user.findUnique({
      where: { email: identity.email.toLowerCase() },
      select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true },
    })) ?? undefined;
  }
  if (user?.disabledAt) throw new GoogleOAuthError("This account is suspended.");

  if (!user) {
    const fullName = (identity.name?.trim() || identity.email.split("@")[0] || "Connect member").slice(0, 80);
    user = await prisma.user.create({
      data: {
        email: identity.email.toLowerCase(),
        username: createUsername(identity.email),
        profile: { create: { fullName } },
        oauthAccounts: {
          create: {
            provider: "GOOGLE",
            providerAccountId: identity.sub,
          },
        },
      },
      select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true },
    });
    accountLinked = true;
  }

  if (!accountLinked) {
    await prisma.oAuthAccount.create({
      data: { provider: "GOOGLE", providerAccountId: identity.sub, userId: user.id },
    });
  }

  const rawCode = randomBytes(32).toString("base64url");
  await prisma.oAuthLoginCode.create({
    data: {
      id: hashIdentifier(rawCode),
      userId: user.id,
      expiresAt: new Date(Date.now() + 60 * 1000),
    },
  });
  return rawCode;
}
