import { Router, Response } from "express";
import { AuditAction, AuditSeverity, Prisma } from "@prisma/client";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { addSseClient, removeSseClient } from "../../lib/sseManager";
import { logger } from "../../lib/logger";
import { requireAdmin } from "./helpers";

const GRADE_TARGET_TYPES = ["Grades", "Grade", "Grade Edit Request", "GradeEditRequest"];

const contains = (value: string): Prisma.AuditLogWhereInput => ({
  targetType: { contains: value, mode: "insensitive" },
});

const inTargetTypes = (...values: string[]): Prisma.AuditLogWhereInput => ({
  targetType: { in: values },
});

// "Grades" also covers ECR exports and AIMS link/unlink events. Exclude those
// so the grade-change counter reflects actual grade data mutations only.
const GRADE_MUTATION_WHERE: Prisma.AuditLogWhereInput = {
  targetType: { in: GRADE_TARGET_TYPES },
  NOT: [
    { target: { startsWith: "E-Class-Record Export" } },
    { target: { startsWith: "AIMS Course Link" } },
    { target: { startsWith: "AIMS Course Unlink" } },
  ],
};

const CATEGORY_FILTERS: Record<string, Prisma.AuditLogWhereInput> = {
  grades: {
    OR: [
      inTargetTypes(...GRADE_TARGET_TYPES),
      { targetType: { contains: "grade edit", mode: "insensitive" } },
    ],
  },
  attendance: contains("attendance"),
  accounts: {
    OR: [contains("user"), contains("account")],
  },
  records: {
    OR: [
      contains("class"),
      contains("section"),
      contains("student"),
      contains("enroll"),
      contains("eosy"),
      contains("remedial"),
      contains("external"),
      contains("teacher archive"),
    ],
  },
  system: {
    OR: [
      contains("setting"),
      contains("system"),
      contains("school year"),
      contains("lock"),
      contains("config"),
      contains("grading"),
      contains("transmut"),
      contains("calendar"),
      contains("label"),
      contains("logo"),
      contains("color scheme"),
      contains("dev"),
    ],
  },
  auth: {
    OR: [
      contains("auth"),
      contains("sso"),
      contains("login"),
      contains("logout"),
      contains("session"),
    ],
  },
  forms: {
    OR: [contains("template"), contains("form"), contains("export"), contains("import")],
  },
  integrations: {
    OR: [
      contains("atlas"),
      contains("aims"),
      contains("enrollpro"),
      contains("sync"),
      contains("integration"),
    ],
  },
};

type QueryMap = Record<string, unknown>;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

function buildAuditLogWhere(query: QueryMap): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  const and: Prisma.AuditLogWhereInput[] = [];

  const action = asString(query.action);
  if (action && action !== "all") {
    where.action = action.toUpperCase() as AuditAction;
  }

  const severity = asString(query.severity);
  if (severity && severity !== "all") {
    where.severity = severity.toUpperCase() as AuditSeverity;
  }

  const network = asString(query.network);
  if (network && network !== "all") {
    where.network = network;
  }

  const deviceType = asString(query.deviceType);
  if (deviceType && deviceType !== "all") {
    where.deviceType = deviceType;
  }

  const outcome = asString(query.outcome);
  if (outcome && outcome !== "all") {
    where.outcome = outcome;
  }

  const userId = asString(query.userId);
  if (userId && userId !== "all") {
    where.userId = userId;
  }

  const userRole = asString(query.userRole);
  if (userRole && userRole !== "all") {
    where.userRole = userRole.toUpperCase();
  }

  const targetType = asString(query.targetType);
  if (targetType && targetType !== "all") {
    where.targetType = targetType;
  }

  const category = asString(query.category);
  if (category && category !== "all" && CATEGORY_FILTERS[category]) {
    and.push(CATEGORY_FILTERS[category]);
  }

  // Date range — `to` is inclusive of the whole day
  const rawFrom = asString(query.from);
  const rawTo = asString(query.to);
  const fromDate = rawFrom ? new Date(rawFrom) : null;
  const toDate = rawTo ? new Date(rawTo) : null;
  if ((fromDate && !isNaN(fromDate.getTime())) || (toDate && !isNaN(toDate.getTime()))) {
    where.createdAt = {};
    if (fromDate && !isNaN(fromDate.getTime())) where.createdAt.gte = fromDate;
    if (toDate && !isNaN(toDate.getTime())) {
      toDate.setHours(23, 59, 59, 999);
      where.createdAt.lte = toDate;
    }
  }

  const search = asString(query.search);
  if (search) {
    where.OR = [
      { userName: { contains: search, mode: "insensitive" } },
      { userRole: { contains: search, mode: "insensitive" } },
      { target: { contains: search, mode: "insensitive" } },
      { targetType: { contains: search, mode: "insensitive" } },
      { details: { contains: search, mode: "insensitive" } },
      { ipAddress: { contains: search, mode: "insensitive" } },
      { browser: { contains: search, mode: "insensitive" } },
      { os: { contains: search, mode: "insensitive" } },
      { deviceType: { contains: search, mode: "insensitive" } },
      { network: { contains: search, mode: "insensitive" } },
      { user: { username: { contains: search, mode: "insensitive" } } },
    ];
  }

  if (and.length > 0) {
    where.AND = and;
  }

  return where;
}

export default function (router: Router) {
  // Get audit logs with filtering
  router.get("/logs", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { limit = "50", offset = "0" } = req.query;
      const where = buildAuditLogWhere(req.query as QueryMap);

      const [logs, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          take: parseInt(limit as string),
          skip: parseInt(offset as string),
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
          where: { createdAt: { gte: startOfToday }, userId: { not: null } },
        }),
      ]);

      res.json({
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
      });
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
          by: ["userId", "userName", "userRole"],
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
      const gradeMap = new Map(gradeGroups.map((group) => [group.userId, group._count]));
      const criticalMap = new Map(criticalGroups.map((group) => [group.userId, group._count]));

      const roleOrder: Record<string, number> = { TEACHER: 0, ADMIN: 1, REGISTRAR: 2 };

      const actors = actorGroups
        .map((group) => {
          const user = group.userId ? userMap.get(group.userId) : undefined;
          const fullName = user
            ? `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim()
            : "";
          return {
            userId: group.userId as string,
            name: fullName || group.userName,
            role: user?.role ?? group.userRole,
            employeeId: user?.username ?? null,
            total: group._count,
            gradeChanges: gradeMap.get(group.userId as string) ?? 0,
            critical: criticalMap.get(group.userId as string) ?? 0,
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
  router.get("/logs/stream", authenticateToken, requireAdmin, (req: AuthRequest, res: Response): void => {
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
  router.get("/logs/export", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const where = buildAuditLogWhere(req.query as QueryMap);
      const logs = await prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 5000,
        include: { user: { select: { username: true } } },
      });

      const escape = (value: unknown) => String(value ?? "").replace(/"/g, '""');

      const csv = [
        "ID,User ID,Employee ID,Action,User,Role,Target Type,Target ID,Target,Details,IP Address,Network,Device Type,Browser,OS,Outcome,Method,Path,Severity,Date/Time",
        ...logs.map(
          (log) =>
            `"${escape(log.id)}","${escape(log.userId)}","${escape(log.user?.username)}","${escape(log.action)}","${escape(log.userName)}","${escape(log.userRole)}","${escape(log.targetType)}","${escape(log.targetId)}","${escape(log.target)}","${escape(log.details)}","${escape(log.ipAddress)}","${escape(log.network)}","${escape(log.deviceType)}","${escape(log.browser)}","${escape(log.os)}","${escape(log.outcome)}","${escape(log.requestMethod)}","${escape(log.requestPath)}","${escape(log.severity)}","${escape(log.createdAt.toISOString())}"`
        ),
      ].join("\n");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="audit-logs-${Date.now()}.csv"`);
      res.send(`\uFEFF${csv}`);
    } catch (error) {
      logger.error("Error exporting audit logs:", error);
      res.status(500).json({ message: "Failed to export audit logs" });
    }
  });
}
