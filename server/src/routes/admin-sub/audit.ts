import { Router, Response } from "express";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { authenticateToken, authenticateSseToken, AuthRequest } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { addSseClient, removeSseClient } from "../../lib/sseManager";
import { logger } from "../../lib/logger";
import { requireAdmin } from "./helpers";
import { validate } from "../../middleware/validate";
import { auditLogQuerySchema } from "../../schemas/audit";
import { buildAuditLogWhere, GRADE_MUTATION_WHERE } from "../../lib/auditQuery";
import { escapeCsvCell } from "../../lib/auditCsv";
import { createAuditLog } from "../../lib/audit";
import { shouldLogCondition } from "../../lib/auditThrottle";

const AUDIT_VIEW_THROTTLE_MS = 5 * 60 * 1000;

export default function (router: Router) {
  // Get audit logs with filtering
  router.get(
    "/logs",
    authenticateToken,
    requireAdmin,
    validate(auditLogQuerySchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const limit = Number(req.query.limit ?? 50);
      const offset = Number(req.query.offset ?? 0);
      const where = buildAuditLogWhere(req.query as Record<string, unknown>);

      const [logs, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          take: limit,
          skip: offset,
          orderBy: { createdAt: "desc" },
          include: { user: { select: { username: true } } },
        }),
        prisma.auditLog.count({ where }),
      ]);

      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);

      const [
        actionCounts,
        severityCounts,
        todayCount,
        failedCount,
        deviceGroups,
        gradeChangeCount,
        activeStaffGroups,
      ] = await Promise.all([
        prisma.auditLog.groupBy({ by: ["action"], _count: true }),
        prisma.auditLog.groupBy({ by: ["severity"], _count: true }),
        prisma.auditLog.count({ where: { createdAt: { gte: startOfToday } } }),
        prisma.auditLog.count({ where: { outcome: "failure" } }),
        prisma.auditLog.groupBy({ by: ["ipAddress"], where: { ipAddress: { not: null } } }),
        prisma.auditLog.count({ where: GRADE_MUTATION_WHERE }),
        prisma.auditLog.groupBy({
          by: ["userId"],
          where: {
            createdAt: { gte: startOfToday },
            userId: { not: null },
            outcome: "success",
          },
        }),
      ]);

      const payload = {
        logs: logs.map((log) => ({
          id: log.id,
          action: log.action.toLowerCase(),
          user: log.userName,
          userRole: log.userRole,
          userId: log.userId,
          username: log.user?.username ?? null,
          target: log.target,
          targetType: log.targetType,
          targetId: log.targetId,
          details: log.details,
          ipAddress: log.ipAddress,
          browser: log.browser,
          os: log.os,
          deviceType: log.deviceType,
          network: log.network,
          outcome: log.outcome,
          requestMethod: log.requestMethod,
          requestPath: log.requestPath,
          userAgent: log.userAgent,
          metadata: log.metadata,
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
        })),
        total,
        counts: {
          total: await prisma.auditLog.count(),
          creates: actionCounts.find((c) => c.action === "CREATE")?._count || 0,
          updates: actionCounts.find((c) => c.action === "UPDATE")?._count || 0,
          deletes: actionCounts.find((c) => c.action === "DELETE")?._count || 0,
          logins:
            (actionCounts.find((c) => c.action === "LOGIN")?._count || 0) +
            (actionCounts.find((c) => c.action === "LOGOUT")?._count || 0),
          critical: severityCounts.find((c) => c.severity === "CRITICAL")?._count || 0,
          today: todayCount,
          failed: failedCount,
          uniqueDevices: deviceGroups.filter((g) => g.ipAddress).length,
          gradeChanges: gradeChangeCount,
          activeStaff: activeStaffGroups.length,
        },
      };

      const page = Math.floor(offset / limit) + 1;
      if (
        req.user &&
        shouldLogCondition(`audit-view:${req.user.id}`, AUDIT_VIEW_THROTTLE_MS)
      ) {
        await createAuditLog(
          AuditAction.VIEW,
          req.user,
          "Audit Log",
          "AuditLog",
          `Viewed audit logs (page ${page}, ${limit} events per page)`,
          req.ip,
          AuditSeverity.INFO,
          undefined,
          { page, limit },
          "success",
          { broadcast: false }
        );
      }

      res.json(payload);
    } catch (error) {
      logger.error("Error fetching audit logs:", error);
      res.status(500).json({ message: "Failed to fetch audit logs" });
    }
  });

  // Per-staff activity facets — drives the "Staff activity" view and the
  // staff filter. Teachers are listed first so grade edits are easy to trace.
  router.get("/logs/facets", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const [actorGroups, gradeGroups, criticalGroups, targetTypeGroups] = await Promise.all([
        prisma.auditLog.groupBy({
          // One actor = one user. Grouping by name/role as well split the same
          // person whenever a stored name differed (e.g. "Jose Rizal" vs
          // "ADMIN"), which produced duplicate staff rows and duplicate React
          // keys. Names are resolved from User below.
          by: ["userId"],
          where: { userId: { not: null } },
          _count: true,
          _max: { createdAt: true },
        }),
        prisma.auditLog.groupBy({
          by: ["userId"],
          where: { userId: { not: null }, ...GRADE_MUTATION_WHERE },
          _count: true,
        }),
        prisma.auditLog.groupBy({
          by: ["userId"],
          where: { userId: { not: null }, severity: AuditSeverity.CRITICAL },
          _count: true,
        }),
        prisma.auditLog.groupBy({ by: ["targetType"], _count: true }),
      ]);

      const userIds = actorGroups
        .map((group) => group.userId)
        .filter((id): id is string => Boolean(id));

      const users = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: {
          id: true,
          username: true,
          firstName: true,
          lastName: true,
          role: true,
        },
      });
      const userMap = new Map(users.map((user) => [user.id, user]));

      // Deleted/pruned users keep their audit history but no User row. Use the
      // latest stored identity for the staff list so they do not disappear.
      const missingUserIds = userIds.filter((id) => !userMap.has(id));
      const fallbackRows = missingUserIds.length
        ? await prisma.auditLog.findMany({
            where: { userId: { in: missingUserIds } },
            orderBy: { createdAt: "desc" },
            distinct: ["userId"],
            select: { userId: true, userName: true, userRole: true },
          })
        : [];
      const fallbackMap = new Map(
        fallbackRows.map((row) => [row.userId as string, row]),
      );

      const gradeMap = new Map(gradeGroups.map((group) => [group.userId, group._count]));
      const criticalMap = new Map(criticalGroups.map((group) => [group.userId, group._count]));

      const roleOrder: Record<string, number> = { TEACHER: 0, ADMIN: 1, REGISTRAR: 2 };

      const actors = actorGroups
        .map((group) => {
          const userId = group.userId as string;
          const user = userMap.get(userId);
          const fallback = fallbackMap.get(userId);
          const fullName = user
            ? `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim()
            : "";
          return {
            userId,
            name: fullName || fallback?.userName || "Unknown user",
            role: user?.role ?? fallback?.userRole ?? "UNKNOWN",
            employeeId: user?.username ?? null,
            total: group._count,
            gradeChanges: gradeMap.get(userId) ?? 0,
            critical: criticalMap.get(userId) ?? 0,
            lastActiveAt: group._max.createdAt,
          };
        })
        .sort(
          (a, b) =>
            (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) || b.total - a.total
        );

      res.json({
        actors,
        targetTypes: targetTypeGroups
          .map((group) => ({ targetType: group.targetType, count: group._count }))
          .sort((a, b) => b.count - a.count),
      });
    } catch (error) {
      logger.error("Error fetching audit log facets:", error);
      res.status(500).json({ message: "Failed to fetch audit log summary" });
    }
  });

  // Real-time SSE stream for audit logs
  router.get("/logs/stream", authenticateSseToken, requireAdmin, (req: AuthRequest, res: Response): void => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 30000);

    addSseClient(res);

    req.on("close", () => {
      clearInterval(heartbeat);
      removeSseClient(res);
    });
  });

  // Export audit logs (CSV) — respects the same filters as the table.
  router.get(
    "/logs/export",
    authenticateToken,
    requireAdmin,
    validate(auditLogQuerySchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const where = buildAuditLogWhere(req.query as Record<string, unknown>);
      const logs = await prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 5001,
        include: { user: { select: { username: true } } },
      });
      const truncated = logs.length > 5000;
      const rows = truncated ? logs.slice(0, 5000) : logs;

      const escape = escapeCsvCell;

      const csv = [
        "ID,User ID,Employee ID,Action,User,Role,Target Type,Target ID,Target,Details,IP Address,Network,Device Type,Browser,OS,Outcome,Method,Path,Severity,Date/Time",
        ...rows.map(
          (log) =>
            `"${escape(log.id)}","${escape(log.userId)}","${escape(log.user?.username)}","${escape(log.action)}","${escape(log.userName)}","${escape(log.userRole)}","${escape(log.targetType)}","${escape(log.targetId)}","${escape(log.target)}","${escape(log.details)}","${escape(log.ipAddress)}","${escape(log.network)}","${escape(log.deviceType)}","${escape(log.browser)}","${escape(log.os)}","${escape(log.outcome)}","${escape(log.requestMethod)}","${escape(log.requestPath)}","${escape(log.severity)}","${escape(log.createdAt.toISOString())}"`
        ),
      ].join("\n");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="audit-logs-${Date.now()}.csv"`);
      res.setHeader("X-Audit-Export-Count", String(rows.length));
      if (truncated) res.setHeader("X-Audit-Export-Truncated", "true");

      // Record the egress before the file leaves the server. The export query
      // already ran, so this row is not inside its own CSV.
      if (req.user) {
        await createAuditLog(
          AuditAction.EXPORT,
          req.user,
          "Audit Log Export",
          "AuditLog",
          `Exported ${rows.length} audit event(s) to CSV${truncated ? " (truncated to 5,000)" : ""}`,
          req.ip,
          AuditSeverity.WARNING,
          undefined,
          { exported: rows.length, truncated },
          "success"
        );
      }

      res.send(`\uFEFF${csv}`);
    } catch (error) {
      logger.error("Error exporting audit logs:", error);
      res.status(500).json({ message: "Failed to export audit logs" });
    }
  });
}
