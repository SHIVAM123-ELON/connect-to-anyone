import { createHmac, randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "./db.js";

function readJwtSecret(): string {
  const value = process.env.JWT_SECRET;
  if (!value || value.length < 32) {
    throw new Error("JWT_SECRET must be set to at least 32 characters.");
  }
  return value;
}
const secret = readJwtSecret();

export function hashIdentifier(value: string) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

export interface AuthenticatedRequest extends Request {
  auth?: { userId: string; sessionId: string };
}

export function issueToken(userId: string) {
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const token = jwt.sign({ sub: userId }, secret, {
    jwtid: sessionId,
    expiresIn: "7d",
    issuer: "connect-to-anyone",
    audience: "connect-to-anyone-web",
  });
  return { token, sessionId, expiresAt };
}

export async function resolveToken(token: string) {
  const payload = jwt.verify(token, secret, {
    issuer: "connect-to-anyone",
    audience: "connect-to-anyone-web",
    algorithms: ["HS256"],
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof payload.sub !== "string" ||
    typeof payload.jti !== "string"
  ) {
    return null;
  }

  const session = await prisma.session.findUnique({
    where: { id: payload.jti },
    select: { id: true, userId: true, expiresAt: true, revokedAt: true, user: { select: { disabledAt: true } } },
  });
  if (
    !session ||
    session.userId !== payload.sub ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    session.user.disabledAt
  ) {
    return null;
  }
  return { userId: session.userId, sessionId: session.id };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const auth = await resolveToken(header.slice(7));
    if (!auth) {
      res.status(401).json({ error: "Session is invalid or expired." });
      return;
    }
    (req as AuthenticatedRequest).auth = auth;
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      res.status(401).json({ error: "Session is invalid or expired." });
      return;
    }
    next(error);
  }
}

export function authOf(req: Request) {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth) throw new Error("Authenticated route missing auth context.");
  return auth;
}

export async function requireOwner(req: Request, res: Response, next: NextFunction) {
  const { userId } = authOf(req);
  try {
    const owner = await prisma.ownerAccount.findUnique({
      where: { id: true },
      select: { userId: true },
    });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (owner?.userId !== userId || user?.role !== "OWNER") {
      res.status(403).json({ error: "Super Owner access required." });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function requireOwnerPermission(
  permission: "REPORTS_REVIEW" | "CONTENT_MODERATE" | "USERS_SUSPEND" | "ANALYTICS_VIEW" |
    ("REPORTS_REVIEW" | "CONTENT_MODERATE" | "USERS_SUSPEND" | "ANALYTICS_VIEW")[],
) {
  const allowedPermissions = Array.isArray(permission) ? permission : [permission];
  return async (req: Request, res: Response, next: NextFunction) => {
    const { userId } = authOf(req);
    try {
      const [owner, user] = await Promise.all([
        prisma.ownerAccount.findUnique({ where: { id: true }, select: { userId: true } }),
        prisma.user.findUnique({
          where: { id: userId },
          select: { role: true, teamMembership: { select: { permissions: true } } },
        }),
      ]);
      if (owner?.userId === userId && user?.role === "OWNER") {
        next();
        return;
      }
      if (user?.role === "TEAM" && allowedPermissions.some((value) => user.teamMembership?.permissions.includes(value))) {
        next();
        return;
      }
      res.status(403).json({ error: "You do not have permission to perform this action." });
    } catch (error) {
      next(error);
    }
  };
}
