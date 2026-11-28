import { Request, Response, NextFunction } from "express";
import crypto from "crypto";

function constantTimeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return crypto.timingSafeEqual(bufA, bufB);
}

function readHeader(req: Request, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0];
  return raw;
}

/**
 * Build a service-to-service auth middleware with one or more accepted header
 * names. The key is read at call time (testable) and FAILS CLOSED — an
 * unconfigured key must never open the integration endpoints.
 */
export function serviceAuthWithHeaderAliases(
  ...headerNames: string[]
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const ENROLLPRO_API_KEY = process.env.ENROLLPRO_API_KEY ?? "";
    if (!ENROLLPRO_API_KEY) {
      res.status(401).json({ error: "Integration authentication is not configured" });
      return;
    }

    const provided = headerNames
      .map((name) => readHeader(req, name))
      .find((value): value is string => Boolean(value));

    if (!provided || !constantTimeCompare(provided, ENROLLPRO_API_KEY)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}

/** Default EnrollPro → SMART auth: X-EnrollPro-API-Key. */
export const serviceAuth = serviceAuthWithHeaderAliases("x-enrollpro-api-key");
