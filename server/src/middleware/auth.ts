import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma";
import { verifyAccessToken } from "../lib/tokens";
import { shouldLogCondition } from "../lib/auditThrottle";
import { logger } from "../lib/logger";

export interface AuthRequest extends Request {
  user?: {
    id: string;
    username: string;
    role: string;
    email?: string;
    status?: string;
    firstName?: string | null;
    lastName?: string | null;
  };
}

async function authenticate(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
  allowQueryToken: boolean
): Promise<void> {
  const authHeader = req.headers["authorization"];
  const headerToken = authHeader && authHeader.split(" ")[1];
  // Axios/EventSource use the httpOnly access cookie. The query-token fallback
  // is restricted to SSE routes for stale clients that still append ?token=.
  const cookieToken = (req as any).cookies?.accessToken as string | undefined;
  const queryToken = allowQueryToken
    ? (req.query.token as string | undefined)
    : undefined;

  // Prefer explicit credentials over a URL token.
  const token = headerToken || cookieToken || queryToken;

  if (!token) {
    res.status(401).json({ message: "Access token required" });
    return;
  }

  const decoded = verifyAccessToken(token);
  if (!decoded) {
    res.status(403).json({ message: "Invalid or expired token" });
    return;
  }

  // Check user status in database — ensures suspended users are blocked immediately
  const dbUser = await prisma.user.findUnique({
    where: { id: decoded.id },
    select: { id: true, status: true, firstName: true, lastName: true },
  });

  if (!dbUser || dbUser.status !== "ACTIVE") {
    res.status(403).json({ message: "Account is not active. Contact administration." });
    return;
  }

  if (queryToken && !headerToken && !cookieToken) {
    const path = req.originalUrl.split("?")[0];
    const key = `sse-query-token:${decoded.id}:${path}`;
    if (shouldLogCondition(key, 60 * 60 * 1000)) {
      // Never log the token itself — only who used the legacy fallback and where.
      logger.warn(`[auth] SSE query token used on ${path} by user ${decoded.id}`);
    }
  }

  req.user = {
    ...decoded,
    firstName: dbUser.firstName,
    lastName: dbUser.lastName,
    status: dbUser.status,
  };
  next();
}

/** Standard auth: Authorization header or httpOnly cookie only. */
export const authenticateToken = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => authenticate(req, res, next, false);

/**
 * SSE auth: same as authenticateToken, plus the legacy `?token=` fallback for
 * EventSource clients that cannot set headers. Scoped to the three /stream
 * routes; never use it on a normal API route.
 */
export const authenticateSseToken = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => authenticate(req, res, next, true);

export const authorizeRoles = (...allowedRoles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ message: "Authentication required" });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ message: "Access denied. Insufficient permissions." });
      return;
    }

    next();
  };
};
