import { Router, Response } from "express";
import { Prisma } from "@prisma/client";
import { authenticateToken, authorizeRoles, AuthRequest } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { logger } from "../../lib/logger";
import { getActiveSchoolYearLabel } from "../../lib/schoolYearResolver";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function singleQueryValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parsePositiveInt(value: unknown, fallback: number): number {
  const raw = singleQueryValue(value);
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export default function registerLoadHistory(router: Router): void {
  router.get(
    "/teaching-load/history",
    authenticateToken,
    authorizeRoles("ADMIN", "REGISTRAR"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const schoolYear =
          singleQueryValue(req.query.schoolYear) ?? (await getActiveSchoolYearLabel());
        const page = parsePositiveInt(req.query.page, 1);
        const limit = Math.min(parsePositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);

        const where: Prisma.AtlasAssignmentChangeWhereInput = { schoolYearLabel: schoolYear };

        const sectionId = singleQueryValue(req.query.sectionId);
        if (sectionId) where.sectionId = sectionId;

        const subjectCode = singleQueryValue(req.query.subjectCode);
        if (subjectCode) {
          where.subjectCode = { equals: subjectCode, mode: "insensitive" };
        }

        const reason = singleQueryValue(req.query.reason);
        if (reason) where.reason = reason;

        const category = singleQueryValue(req.query.category);
        if (category) where.category = category;

        const teacherId = singleQueryValue(req.query.teacherId);
        if (teacherId) {
          where.OR = [{ facultyId: teacherId }, { previousFacultyId: teacherId }];
        }

        const [total, rows] = await Promise.all([
          prisma.atlasAssignmentChange.count({ where }),
          prisma.atlasAssignmentChange.findMany({
            where,
            orderBy: [{ changedAt: "desc" }, { atlasChangeId: "desc" }],
            skip: (page - 1) * limit,
            take: limit,
          }),
        ]);

        const sectionIds = [
          ...new Set(rows.map((row) => row.sectionId).filter((id): id is string => Boolean(id))),
        ];
        const subjectIds = [
          ...new Set(rows.map((row) => row.subjectId).filter((id): id is string => Boolean(id))),
        ];
        const teacherIds = [
          ...new Set(
            rows
              .flatMap((row) => [row.facultyId, row.previousFacultyId])
              .filter((id): id is string => Boolean(id)),
          ),
        ];

        const [sections, subjects, teachers] = await Promise.all([
          sectionIds.length > 0
            ? prisma.section.findMany({
                where: { id: { in: sectionIds } },
                select: { id: true, name: true, gradeLevel: true },
              })
            : Promise.resolve([]),
          subjectIds.length > 0
            ? prisma.subject.findMany({
                where: { id: { in: subjectIds } },
                select: { id: true, code: true, name: true },
              })
            : Promise.resolve([]),
          teacherIds.length > 0
            ? prisma.teacher.findMany({
                where: { id: { in: teacherIds } },
                select: {
                  id: true,
                  employeeId: true,
                  user: { select: { firstName: true, lastName: true, username: true } },
                },
              })
            : Promise.resolve([]),
        ]);

        const sectionMap = new Map(sections.map((section) => [section.id, section]));
        const subjectMap = new Map(subjects.map((subject) => [subject.id, subject]));
        const teacherNameMap = new Map(
          teachers.map((teacher) => {
            const fullName = [teacher.user.firstName, teacher.user.lastName]
              .filter(Boolean)
              .join(" ")
              .trim();
            return [
              teacher.id,
              fullName || teacher.user.username || teacher.employeeId || teacher.id,
            ];
          }),
        );

        res.json({
          rows: rows.map((row) => {
            const section = row.sectionId ? sectionMap.get(row.sectionId) : undefined;
            const subject = row.subjectId ? subjectMap.get(row.subjectId) : undefined;
            return {
              id: row.id,
              schoolId: row.schoolId,
              schoolYearId: row.schoolYearId,
              atlasChangeId: row.atlasChangeId,
              schoolYearLabel: row.schoolYearLabel,
              subjectCode: row.subjectCode,
              subjectId: row.subjectId,
              resolvedSubjectCode: subject?.code ?? null,
              subjectName: subject?.name ?? null,
              sectionExternalId: row.sectionExternalId,
              sectionId: row.sectionId,
              sectionName: section?.name ?? null,
              sectionGradeLevel: section?.gradeLevel ?? null,
              previousFacultyId: row.previousFacultyId,
              facultyId: row.facultyId,
              previousAtlasId: row.previousAtlasId,
              facultyAtlasId: row.facultyAtlasId,
              previousTeacherName: row.previousFacultyId
                ? teacherNameMap.get(row.previousFacultyId) ?? null
                : null,
              teacherName: row.facultyId ? teacherNameMap.get(row.facultyId) ?? null : null,
              reason: row.reason,
              category: row.category,
              changedAt: row.changedAt,
              changedBy: row.changedBy,
              changedByName: row.changedByName,
              batchKey: row.batchKey,
              resolved: row.resolved,
              discrepancy: row.discrepancy,
              createdAt: row.createdAt,
            };
          }),
          total,
          page,
          limit,
        });
      } catch (err: unknown) {
        logger.error("[AtlasLoadHistory] Route error:", err);
        res.status(500).json({ message: "Failed to load teaching load history" });
      }
    },
  );
}
