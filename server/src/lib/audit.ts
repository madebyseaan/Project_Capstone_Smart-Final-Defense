import { AuditAction, AuditSeverity, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { broadcastLog } from "./sseManager";
import { getAuditContext, normalizeIp } from "./requestContext";
import { logger } from "./logger";

export type AuditOutcome = "success" | "failure";

export interface AuditLogOptions {
  /**
   * Default true. Set false for meta events (for example an audit-log view)
   * that must be recorded without racing an in-flight list fetch.
   */
  broadcast?: boolean;
}

export async function createAuditLog(
  action: AuditAction,
  user: {
    id?: string | null;
    username?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    /** Display name for lib callers that only carry `{ id, name, role }`. */
    name?: string | null;
    role: string;
  },
  target: string,
  targetType: string,
  details: string,
  ipAddress?: string,
  severity: AuditSeverity = AuditSeverity.INFO,
  targetId?: string,
  metadata?: object,
  outcome: AuditOutcome = "success",
  options?: AuditLogOptions
) {
  // Request-scoped context (IP / device / network / route) captured by
  // auditContextMiddleware. Existing call sites get this for free.
  const ctx = getAuditContext();

  const userId = user.id && user.id !== "unknown" ? user.id : undefined;
  // Employee ID — req.user carries username; constructed user objects may not.
  const username = (user as { username?: string | null }).username ?? null;
  // Prefer the structured first/last name. Some lib callers only pass a
  // display `name`; never fall straight from a missing name to the role, or
  // every lib/service action is recorded as "ADMIN"/"REGISTRAR".
  const composedName = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim();
  const suppliedName = typeof user.name === "string" ? user.name.trim() : "";
  const displayName = composedName || suppliedName || user.role;
  // Some direct-IPv4 connections report req.ip as ::ffff:a.b.c.d. Normalize
  // here so every audit row stores the same readable address as its network
  // classification, regardless of whether the caller passed req.ip explicitly.
  const resolvedIp = ipAddress || ctx?.ip;
  const data = {
    action,
    userId,
    userName: displayName,
    userRole: user.role,
    target,
    targetType,
    targetId,
    details,
    ipAddress: resolvedIp ? normalizeIp(resolvedIp) : undefined,
    severity,
    metadata: metadata || undefined,
    userAgent: ctx?.userAgent ?? undefined,
    browser: ctx?.browser ?? undefined,
    os: ctx?.os ?? undefined,
    deviceType: ctx?.deviceType ?? undefined,
    network: ctx?.network ?? undefined,
    outcome,
    requestMethod: ctx?.method ?? undefined,
    requestPath: ctx?.path ?? undefined,
  };

  let log;

  try {
    try {
      log = await prisma.auditLog.create({ data });
    } catch (error) {
      // If a caller passes an ID that no longer exists, keep auth/actions working and write an anonymous audit log.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
        log = await prisma.auditLog.create({
          data: {
            ...data,
            userId: undefined,
          },
        });
      } else {
        throw error;
      }
    }
  } catch (error) {
    // Audit logging is best-effort: it must NEVER fail or delay the business
    // action it is recording. Swallow and report instead of throwing.
    logger.error("[audit] Failed to write audit log:", error);
    return;
  }

  // Push to all connected SSE admin clients. Meta events (audit views) are
  // written silently so they cannot race an in-flight list fetch.
  if (options?.broadcast !== false) {
    try {
      broadcastLog({
        id: log.id,
        action: log.action.toLowerCase(),
        user: log.userName,
        userRole: log.userRole,
        userId: log.userId,
        username,
        target: log.target,
        targetType: log.targetType,
        details: log.details,
        ipAddress: log.ipAddress,
        browser: log.browser,
        os: log.os,
        deviceType: log.deviceType,
        network: log.network,
        outcome: log.outcome,
        requestPath: log.requestPath,
        severity: log.severity.toLowerCase(),
        timestamp: log.createdAt.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }),
        date: log.createdAt.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        }),
        createdAt: log.createdAt,
      });
    } catch (error) {
      logger.error("[audit] Failed to broadcast audit log:", error);
    }
  }
}
