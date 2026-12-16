import { Router, Response } from "express";
import { Term, EnrollmentStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { authenticateToken, AuthRequest, authorizeRoles } from "../../middleware/auth";
import { getActiveSchoolYearLabel } from "../../lib/schoolYearResolver";
import { getTransmutationTable } from "../../lib/transmutationCache";
import { getGradingModeForSchoolYear } from "../../lib/gradingMode";
import { getTermContext } from "../../lib/termContext";
import { logger } from "../../lib/logger";
import {
  ClassAssignmentWithRelations,
  resolveCurrentTerm,
  resolveTermDeadline,
  resolveEffectiveWeightsForClassAssignment,
  isHomeroomGuidanceSubjectCode,
  calculateGrades,
} from "./helpers";

export default function registerDashboard(router: Router): void {
  // Get summary/dashboard data for teacher
  router.get(
    "/dashboard",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
              },
            },
          },
        });

        if (!teacher) {
          res.status(404).json({ message: "Teacher profile not found" });
          return;
        }

        const currentSchoolYear = await getActiveSchoolYearLabel();
        const currentTerm = await resolveCurrentTerm();
        // Additive read-only context (FIX-03a). Fetched once per request; the
        // resolver above shares the same 60 s cache.
        const termContext = await getTermContext();

        const classAssignments = await prisma.classAssignment.findMany({
          where: {
            schoolYear: currentSchoolYear,
            isActive: true,
            // Phase 1B: a substitute sees the classes they are covering, read-only.
            OR: [{ teacherId: teacher.id }, { coverTeacherId: teacher.id }],
          },
          include: {
            subject: true,
            teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
            coverTeacher: {
              include: { user: { select: { firstName: true, lastName: true } } },
            },
            section: {
              include: {
                _count: {
                  select: {
                    enrollments: {
                      where: { status: EnrollmentStatus.ENROLLED, schoolYear: currentSchoolYear },
                    },
                  },
                },
              },
            },
          },
        });

        // Temporary cover from ATLAS: the owner is on leave, someone else teaches.
        // Read-only; it never changes ownership or grades. A cover is live until the
        // end of its inclusive `coverUntil` date (AT-Q11); `null` means no known end.
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const isLiveCover = (ca: any) => !ca.coverUntil || new Date(ca.coverUntil) >= startOfToday;
        // A substitute's expired covers must drop off their dashboard like any other ended class.
        const visibleAssignments = classAssignments.filter(
          (ca: any) => ca.teacherId === teacher.id || isLiveCover(ca)
        );
        // Owner-side notice: only rows this teacher actually owns can put them on leave.
        const coveredAssignments = visibleAssignments.filter(
          (ca: any) => ca.teacherId === teacher.id && ca.coverTeacherId && isLiveCover(ca)
        );
        const coverFroms = coveredAssignments.map((ca: any) => ca.coverFrom).filter(Boolean) as Date[];
        const coverUntils = coveredAssignments.map((ca: any) => ca.coverUntil).filter(Boolean) as Date[];
        const firstCover = coveredAssignments[0] as any;
        const onLeave = coveredAssignments.length > 0
          ? {
              coveredBy: firstCover?.coverTeacher?.user
                ? `${firstCover.coverTeacher.user.firstName ?? ""} ${firstCover.coverTeacher.user.lastName ?? ""}`.trim()
                : null,
              from: coverFroms.length ? new Date(Math.min(...coverFroms.map((d) => d.getTime()))).toISOString() : null,
              until: coverUntils.length ? new Date(Math.max(...coverUntils.map((d) => d.getTime()))).toISOString() : null,
              classes: coveredAssignments.length,
            }
          : null;

        // Substitute-side notice: the viewer is covering someone else's classes.
        const coveringAssignments = visibleAssignments.filter(
          (ca: any) => ca.coverTeacherId === teacher.id && ca.teacherId !== teacher.id
        );
        const coverOwnerNames = [...new Set(
          coveringAssignments
            .map((ca: any) => `${ca.teacher?.user?.firstName ?? ""} ${ca.teacher?.user?.lastName ?? ""}`.trim())
            .filter(Boolean)
        )];
        const myCoverFroms = coveringAssignments.map((ca: any) => ca.coverFrom).filter(Boolean) as Date[];
        const myCoverUntils = coveringAssignments.map((ca: any) => ca.coverUntil).filter(Boolean) as Date[];
        const covering = coveringAssignments.length > 0
          ? {
              ownerNames: coverOwnerNames,
              from: myCoverFroms.length ? new Date(Math.min(...myCoverFroms.map((d) => d.getTime()))).toISOString() : null,
              until: myCoverUntils.length ? new Date(Math.max(...myCoverUntils.map((d) => d.getTime()))).toISOString() : null,
              classes: coveringAssignments.length,
            }
          : null;

        const archivedAssignments = await prisma.classAssignment.findMany({
          where: {
            teacherId: teacher.id,
            schoolYear: currentSchoolYear,
            isActive: false,
          },
          select: {
            id: true, archivedAt: true, archivedReason: true, successorTeacherId: true,
            subject: { select: { code: true, name: true } },
            section: { select: { name: true, gradeLevel: true } },
            _count: { select: { grades: true } },
          },
        });

        // Resolve successor teacher names
        const successorIds = [...new Set(archivedAssignments.map(a => a.successorTeacherId).filter(Boolean))] as string[];
        const successorTeachers = successorIds.length > 0
          ? await prisma.teacher.findMany({
              where: { id: { in: successorIds } },
              include: { user: { select: { firstName: true, lastName: true } } },
            })
          : [];
        const successorNameMap = new Map(successorTeachers.map(t => [t.id, `${t.user.firstName} ${t.user.lastName}`]));

        // Classify archived rows
        function classifyArchived(reason: string | null): string {
          if (reason === 'TEACHER_DEPARTED') return 'REMOVED';
          if (reason === 'ATLAS_REASSIGNED') return 'TRANSFERRED';
          if (reason === 'ATLAS_STALE_WITH_GRADES' || reason === 'ATLAS_STALE_NO_GRADES') return 'REMOVED';
          if (reason === 'Teacher removed from EnrollPro') return 'ENROLLPRO_REMOVED';
          if (reason === 'Teacher suspended') return 'SUSPENDED';
          if (reason === 'Manually removed in SMART') return 'ADMIN_REMOVED';
          if (reason?.startsWith('Year ')) return 'YEAR_ARCHIVE';
          return 'REMOVED';
        }

        const archivedClasses = archivedAssignments.map(a => ({
          id: a.id,
          kind: classifyArchived(a.archivedReason),
          subjectName: a.subject.name,
          subjectCode: a.subject.code,
          sectionName: a.section.name,
          gradeLevel: a.section.gradeLevel,
          archivedAt: a.archivedAt?.toISOString() ?? null,
          archivedReason: a.archivedReason,
          hasGrades: a._count.grades > 0,
          successorTeacherName: a.successorTeacherId ? successorNameMap.get(a.successorTeacherId) ?? null : null,
        }));

        const removedCount = archivedClasses.filter(a => a.kind !== 'TRANSFERRED' && a.kind !== 'YEAR_ARCHIVE').length;
        const transferredCount = archivedClasses.filter(a => a.kind === 'TRANSFERRED').length;

        const activeTeachingAssignments = visibleAssignments.filter(
          (ca: ClassAssignmentWithRelations) => !isHomeroomGuidanceSubjectCode(ca.subject.code) && ca.section._count.enrollments > 0
        );

        const uniqueSectionEnrollments = new Map<string, number>();
        for (const ca of visibleAssignments) {
          if (!uniqueSectionEnrollments.has(ca.sectionId)) {
            uniqueSectionEnrollments.set(ca.sectionId, ca.section._count.enrollments);
          }
        }

          // Add advisory sections â€” EnrollPro assigns the teacher as class adviser.
          // Only include advisory sections not already covered by a class assignment.
          const advisorySections = await prisma.section.findMany({
            where: {
              adviserId: teacher.id,
              schoolYear: currentSchoolYear,
              isPlaceholder: false,
              id: { notIn: [...uniqueSectionEnrollments.keys()] },
            },
            include: {
              _count: {
                select: {
                  enrollments: {
                    where: { status: EnrollmentStatus.ENROLLED, schoolYear: currentSchoolYear },
                  },
                },
              },
            },
          });
          for (const sec of advisorySections) {
            uniqueSectionEnrollments.set(sec.id, sec._count.enrollments);
          }

          const totalStudents = [...uniqueSectionEnrollments.values()].reduce((sum, n) => sum + n, 0);
          const totalTeachingClasses = activeTeachingAssignments.length;
          const totalSections = uniqueSectionEnrollments.size;

        const gradeDeadline = await resolveTermDeadline(teacher.id, currentSchoolYear);

        res.json({
          teacher: {
            ...teacher,
            name: `${teacher.user.firstName} ${teacher.user.lastName}`,
          },
          stats: {
            totalClasses: totalTeachingClasses,
            totalSections,
            totalStudents,
            subjects: [...new Set(visibleAssignments.map((ca: ClassAssignmentWithRelations) => ca.subject.name))],
            archivedClassesCount: archivedAssignments.length,
          },
          classAssignments: visibleAssignments,
          archivedClassesCount: archivedAssignments.length,
          removedCount,
          transferredCount,
          archivedClasses,
          onLeave,
          covering,
          currentTerm,
          currentSchoolYear,
          termState: termContext.termState,
          currentDate: termContext.currentDate,
          timeSource: termContext.timeSource,
          upcomingTerm: termContext.upcomingTerm,
          gradeDeadline,
        });
      } catch (error) {
        logger.error("Error fetching dashboard:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // Get detailed dashboard statistics with real grade data
  router.get(
    "/dashboard-stats",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
        });

        if (!teacher) {
          res.status(404).json({ message: "Teacher profile not found" });
          return;
        }

        const currentSY = await getActiveSchoolYearLabel();
        const currentTerm = await resolveCurrentTerm();

        const classAssignments = await prisma.classAssignment.findMany({
          where: {
            schoolYear: currentSY,
            isActive: true,
            // Phase 1B: count the classes a substitute is currently covering.
            OR: [{ teacherId: teacher.id }, { coverTeacherId: teacher.id }],
          },
          include: {
            subject: true,
            section: {
              include: {
                enrollments: {
                  where: { status: EnrollmentStatus.ENROLLED, schoolYear: currentSY },
                  include: {
                    student: true,
                  },
                },
              },
            },
            grades: {
              where: { term: currentTerm as Term },
            },
          },
        });

        // Calculate stats for each class
        const startOfTodayStats = new Date();
        startOfTodayStats.setHours(0, 0, 0, 0);
        // Drop expired covers so a substitute stops seeing classes whose cover ended.
        const scopedAssignments = classAssignments.filter(
          (ca: any) => ca.teacherId === teacher.id || !ca.coverUntil || new Date(ca.coverUntil) >= startOfTodayStats
        );
        const classStats = await Promise.all(scopedAssignments.map(async (ca: any) => {
          const isHG = isHomeroomGuidanceSubjectCode(ca.subject.code);
          const totalStudents = ca.section.enrollments.length;

          let gradesForStats: any[] = ca.grades;
          if (!isHG) {
            const effectiveWeights = await resolveEffectiveWeightsForClassAssignment(ca.id);
            const gradingMode = await getGradingModeForSchoolYear(ca.schoolYear);
            gradesForStats = await Promise.all(ca.grades.map(async (g: any) => {
              if (g.quarterlyGrade !== null) return g;

              const recalculated = await calculateGrades(
                (g.writtenWorkScores as Array<{ name: string; score: number; maxScore: number }> | null) ?? null,
                (g.perfTaskScores as Array<{ name: string; score: number; maxScore: number }> | null) ?? null,
                g.quarterlyAssessScore ?? 0,
                g.quarterlyAssessMax ?? 100,
                effectiveWeights.ww,
                effectiveWeights.pt,
                effectiveWeights.qa,
                gradingMode
              );

              return {
                ...g,
                writtenWorkPS: recalculated.writtenWorkPS,
                perfTaskPS: recalculated.perfTaskPS,
                quarterlyAssessPS: recalculated.quarterlyAssessPS,
                initialGrade: recalculated.initialGrade,
                quarterlyGrade: recalculated.quarterlyGrade,
              };
            }));
          }

          const gradesWithScore = isHG
            ? []
            : gradesForStats.filter((g: any) => {
                const hasWW = Array.isArray(g.writtenWorkScores) && g.writtenWorkScores.length > 0 &&
                  g.writtenWorkScores.some((s: any) => s.score > 0);
                const hasPT = Array.isArray(g.perfTaskScores) && g.perfTaskScores.length > 0 &&
                  g.perfTaskScores.some((s: any) => s.score > 0);
                const hasQA = typeof g.quarterlyAssessScore === 'number' && g.quarterlyAssessScore > 0;
                return hasWW || hasPT || hasQA;
              });
          const gradedCount = gradesWithScore.length;

          // Calculate average grade
          const avgGrade = gradedCount > 0
            ? Math.round(gradesWithScore.reduce((sum: number, g: any) => sum + g.quarterlyGrade, 0) / gradedCount)
            : null;

          // Calculate passing rate
          const passingCount = gradesWithScore.filter((g: any) => g.quarterlyGrade >= 75).length;
          const passingRate = gradedCount > 0 ? Math.round((passingCount / gradedCount) * 100) : 0;

          // Find students needing attention (below 75)
          const studentsAtRisk = isHG ? [] : gradesForStats
            .filter((g: any) => {
              const hasWW = Array.isArray(g.writtenWorkScores) && g.writtenWorkScores.length > 0 &&
                g.writtenWorkScores.some((s: any) => s.score > 0);
              const hasPT = Array.isArray(g.perfTaskScores) && g.perfTaskScores.length > 0 &&
                g.perfTaskScores.some((s: any) => s.score > 0);
              const hasQA = typeof g.quarterlyAssessScore === 'number' && g.quarterlyAssessScore > 0;
              const hasScores = hasWW || hasPT || hasQA;
              return hasScores && g.quarterlyGrade !== null && g.quarterlyGrade < 75;
            })
            .map((g: any) => {
              const enrollment = ca.section.enrollments.find((e: any) => e.student.id === g.studentId);
              return enrollment ? {
                id: g.studentId,
                name: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
                grade: g.quarterlyGrade,
                class: `${ca.subject.name} - ${ca.section.name}`,
              } : null;
            })
            .filter(Boolean);

          // Find honors students (90+) and with honors (85-89)
          const honorsStudents = isHG ? [] : gradesForStats
            .filter((g: any) => {
              const hasWW = Array.isArray(g.writtenWorkScores) && g.writtenWorkScores.length > 0 &&
                g.writtenWorkScores.some((s: any) => s.score > 0);
              const hasPT = Array.isArray(g.perfTaskScores) && g.perfTaskScores.length > 0 &&
                g.perfTaskScores.some((s: any) => s.score > 0);
              const hasQA = typeof g.quarterlyAssessScore === 'number' && g.quarterlyAssessScore > 0;
              return (hasWW || hasPT || hasQA) && g.quarterlyGrade !== null && g.quarterlyGrade >= 90;
            })
            .map((g: any) => {
              const enrollment = ca.section.enrollments.find((e: any) => e.student.id === g.studentId);
              return enrollment ? {
                id: g.studentId,
                name: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
                grade: g.quarterlyGrade,
                honor: g.quarterlyGrade >= 98 ? "Highest Honors" : g.quarterlyGrade >= 95 ? "High Honors" : "Honors",
              } : null;
            })
            .filter(Boolean);

          const withHonorsStudents = isHG ? [] : gradesForStats
            .filter((g: any) => {
              const hasWW = Array.isArray(g.writtenWorkScores) && g.writtenWorkScores.length > 0 &&
                g.writtenWorkScores.some((s: any) => s.score > 0);
              const hasPT = Array.isArray(g.perfTaskScores) && g.perfTaskScores.length > 0 &&
                g.perfTaskScores.some((s: any) => s.score > 0);
              const hasQA = typeof g.quarterlyAssessScore === 'number' && g.quarterlyAssessScore > 0;
              return (hasWW || hasPT || hasQA) && g.quarterlyGrade !== null && g.quarterlyGrade >= 85 && g.quarterlyGrade < 90;
            })
            .map((g: any) => {
              const enrollment = ca.section.enrollments.find((e: any) => e.student.id === g.studentId);
              return enrollment ? {
                id: g.studentId,
                name: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
                grade: g.quarterlyGrade,
                honor: "With Honors",
              } : null;
            })
            .filter(Boolean);

          return {
            id: ca.id,
            subjectCode: ca.subject.code,
            subjectName: ca.subject.name,
            sectionName: ca.section.name,
            gradeLevel: ca.section.gradeLevel,
            totalStudents,
            gradedCount,
            passingCount,
            avgGrade,
            passingRate,
            studentsAtRisk,
            honorsStudents,
            withHonorsStudents,
            rotationTermRank: (ca.subject as any).rotationTermRank ?? null,
            rotationOffTerm: !!(ca.subject as any).rotationTermRank && `T${(ca.subject as any).rotationTermRank}` !== currentTerm,
          };
        }));

        // Aggregate stats â€” deduplicate rotational subjects (TLE, Science) by section
        // Each rotational component (e.g., SCI_BIO, SCI_CHEM, SCI_ES) shares the same students
        const allStudentsAtRisk = classStats.flatMap((cs: any) => cs.studentsAtRisk);

        // Deduplicate gradedCount by section+gradeLevel (rotational components share students)
        const seenSectionsForGraded = new Map<string, number>();
        for (const cs of classStats) {
          const key = `${cs.sectionName}::${cs.gradeLevel}`;
          if (!seenSectionsForGraded.has(key)) {
            seenSectionsForGraded.set(key, cs.gradedCount);
          } else {
            seenSectionsForGraded.set(key, Math.max(seenSectionsForGraded.get(key)!, cs.gradedCount));
          }
        }
        const totalGraded = Array.from(seenSectionsForGraded.values()).reduce((a, b) => a + b, 0);

        const seenSections = new Set<string>();
        const totalStudents = classStats.reduce((sum: number, cs: any) => {
          if (seenSections.has(cs.sectionName + cs.gradeLevel)) return sum;
          seenSections.add(cs.sectionName + cs.gradeLevel);
          return sum + cs.totalStudents;
        }, 0);

        // Overall passing rate: share of graded student-subject records at or above passing.
        // Both sides must use the same raw population â€” weighting on totalGraded (which is
        // deduplicated per section) while summing every class inflates the rate above 100%
        // whenever a teacher has multiple classes in the same section.
        const totalGradedRecords = classStats.reduce((sum: number, cs: any) => sum + cs.gradedCount, 0);
        const totalPassingRecords = classStats.reduce((sum: number, cs: any) => sum + cs.passingCount, 0);
        const overallPassingRate = totalGradedRecords > 0
          ? Math.round((totalPassingRecords / totalGradedRecords) * 100)
          : 0;

        // Grade submission rate: group by section, count each section once
        const academicClassStats = classStats.filter((cs: any) => !cs.subjectCode?.toUpperCase().startsWith('HG'));
        const sectionGradedMap = new Map<string, { total: number; graded: number }>();
        for (const cs of academicClassStats) {
          const key = `${cs.sectionName}::${cs.gradeLevel}`;
          const existing = sectionGradedMap.get(key);
          if (existing) {
            existing.total = Math.max(existing.total, cs.totalStudents);
            existing.graded = Math.max(existing.graded, cs.gradedCount);
          } else {
            sectionGradedMap.set(key, { total: cs.totalStudents, graded: cs.gradedCount });
          }
        }
        const uniqueSections = Array.from(sectionGradedMap.values());
        // Sections with 0 enrolled students are not gradeable â€” exclude from both
        // numerator and denominator, otherwise 0 >= 0 counts them as "submitted".
        const gradeableSections = uniqueSections.filter((s) => s.total > 0);
        const gradeSubmissionRate = gradeableSections.length > 0
          ? Math.round(gradeableSections.filter((s) => s.graded >= s.total).length / gradeableSections.length * 100)
          : 0;

        const gradeDeadline = await resolveTermDeadline(teacher.id, currentSY);

        // Compute classified archived data for dashboard-stats
        const archivedAssignmentsStats = await prisma.classAssignment.findMany({
          where: { teacherId: teacher.id, schoolYear: currentSY, isActive: false },
          select: {
            id: true, archivedAt: true, archivedReason: true, successorTeacherId: true,
            subject: { select: { code: true, name: true } },
            section: { select: { name: true, gradeLevel: true } },
            _count: { select: { grades: true } },
          },
        });
        const successorIdsStats = [...new Set(archivedAssignmentsStats.map(a => a.successorTeacherId).filter(Boolean))] as string[];
        const successorTeachersStats = successorIdsStats.length > 0
          ? await prisma.teacher.findMany({ where: { id: { in: successorIdsStats } }, include: { user: { select: { firstName: true, lastName: true } } } })
          : [];
        const successorNameMapStats = new Map(successorTeachersStats.map(t => [t.id, `${t.user.firstName} ${t.user.lastName}`]));

        function classifyArchivedStats(reason: string | null): string {
          if (reason === 'TEACHER_DEPARTED') return 'REMOVED';
          if (reason === 'ATLAS_REASSIGNED') return 'TRANSFERRED';
          if (reason === 'ATLAS_STALE_WITH_GRADES' || reason === 'ATLAS_STALE_NO_GRADES') return 'REMOVED';
          if (reason === 'Teacher removed from EnrollPro') return 'ENROLLPRO_REMOVED';
          if (reason === 'Teacher suspended') return 'SUSPENDED';
          if (reason === 'Manually removed in SMART') return 'ADMIN_REMOVED';
          if (reason?.startsWith('Year ')) return 'YEAR_ARCHIVE';
          return 'REMOVED';
        }

        const archivedClassesStats = archivedAssignmentsStats.map(a => ({
          id: a.id,
          kind: classifyArchivedStats(a.archivedReason),
          subjectName: a.subject.name,
          subjectCode: a.subject.code,
          sectionName: a.section.name,
          gradeLevel: a.section.gradeLevel,
          archivedAt: a.archivedAt?.toISOString() ?? null,
          archivedReason: a.archivedReason,
          hasGrades: a._count.grades > 0,
          successorTeacherName: a.successorTeacherId ? successorNameMapStats.get(a.successorTeacherId) ?? null : null,
        }));
        const removedCountStats = archivedClassesStats.filter(a => a.kind !== 'TRANSFERRED' && a.kind !== 'YEAR_ARCHIVE').length;
        const transferredCountStats = archivedClassesStats.filter(a => a.kind === 'TRANSFERRED').length;

        // Filter out classes with 0 students (not yet enrolled)
        const activeClassStats = classStats.filter((cs: any) => cs.totalStudents > 0);

        res.json({
          classStats: activeClassStats,
          summary: {
            totalClasses: activeClassStats.length,
            totalStudents,
            totalGraded,
            gradeSubmissionRate,
            overallPassingRate,
            studentsAtRisk: allStudentsAtRisk,
            studentsAtRiskCount: allStudentsAtRisk.length,
          },
          archivedClassesCount: archivedAssignmentsStats.length,
          removedCount: removedCountStats,
          transferredCount: transferredCountStats,
          archivedClasses: archivedClassesStats,
          gradeDeadline,
        });
      } catch (error) {
        logger.error("Error fetching dashboard stats:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // Lightweight endpoint for grade deadline status (used by Class Records page)
  router.get(
    "/deadline-status",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
        });

        if (!teacher) {
          res.status(404).json({ message: "Teacher profile not found" });
          return;
        }

        const currentSchoolYear = await getActiveSchoolYearLabel();

        const gradeDeadline = await resolveTermDeadline(teacher.id, currentSchoolYear);

        res.json({ gradeDeadline });
      } catch (error) {
        logger.error("Error fetching deadline status:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // Get honors students from the teacher's advisory class based on final grades
  router.get(
    "/advisory-honors",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const teacher = await prisma.teacher.findUnique({ where: { userId: req.user?.id } });
        if (!teacher) { res.status(404).json({ message: "Teacher not found" }); return; }

        const { term } = req.query;
        const currentSY = await getActiveSchoolYearLabel();
        const currentTerm = await resolveCurrentTerm();
        const selectedTerm = (term as string) || currentTerm || 'T1';

        const advisorySection = await prisma.section.findFirst({
          where: { adviserId: teacher.id, schoolYear: currentSY },
          include: {
            enrollments: {
              where: { status: 'ENROLLED', schoolYear: currentSY },
              include: { student: true },
            },
          },
        });

        if (!advisorySection) {
          res.json({ advisoryHonors: [], withHonors: [], hasAdvisory: false });
          return;
        }

        const studentIds = advisorySection.enrollments.map((e: any) => e.student.id);

        const classAssignments = await prisma.classAssignment.findMany({
          where: {
            sectionId: advisorySection.id,
            schoolYear: currentSY,
            isActive: true,
          },
          include: { subject: true },
        });
        const nonHgAssignmentIds = classAssignments
          .filter((ca: any) => !isHomeroomGuidanceSubjectCode(ca.subject.code))
          .map((ca: any) => ca.id);

        if (nonHgAssignmentIds.length === 0 || studentIds.length === 0) {
          res.json({ advisoryHonors: [], withHonors: [], hasAdvisory: true });
          return;
        }

        let grades: any[] = [];
        if (selectedTerm === 'FINAL') {
          grades = await prisma.grade.findMany({
            where: {
              classAssignmentId: { in: nonHgAssignmentIds },
              studentId: { in: studentIds },
              quarterlyGrade: { not: null },
            },
          });
        } else {
          grades = await prisma.grade.findMany({
            where: {
              classAssignmentId: { in: nonHgAssignmentIds },
              studentId: { in: studentIds },
              term: selectedTerm as any,
              quarterlyGrade: { not: null },
            },
          });
        }

        // Group grades by student and calculate GWA
        const studentGradesMap = new Map<string, number[]>();

        if (selectedTerm === 'FINAL') {
          const studentSubjectGrades = new Map<string, Map<string, number[]>>();

          for (const grade of grades) {
            if (!studentSubjectGrades.has(grade.studentId)) {
              studentSubjectGrades.set(grade.studentId, new Map());
            }
            const subjectMap = studentSubjectGrades.get(grade.studentId)!;
            if (!subjectMap.has(grade.classAssignmentId)) {
              subjectMap.set(grade.classAssignmentId, []);
            }
            subjectMap.get(grade.classAssignmentId)!.push(grade.quarterlyGrade);
          }

          for (const [studentId, subjects] of studentSubjectGrades.entries()) {
            const finalGrades: number[] = [];
            for (const [caId, qGrades] of subjects.entries()) {
              const finalGrade = qGrades.reduce((a, b) => a + b, 0) / qGrades.length;
              finalGrades.push(finalGrade);
            }
            studentGradesMap.set(studentId, finalGrades);
          }
        } else {
          for (const grade of grades) {
            if (!studentGradesMap.has(grade.studentId)) {
              studentGradesMap.set(grade.studentId, []);
            }
            studentGradesMap.get(grade.studentId)!.push(grade.quarterlyGrade);
          }
        }

        const advisoryHonors: { id: string; name: string; grade: number; honor: string; class: string }[] = [];
        const withHonors: { id: string; name: string; grade: number; honor: string; class: string }[] = [];

        for (const enrollment of (advisorySection.enrollments as any[])) {
          const studentGradesList = studentGradesMap.get(enrollment.student.id);

          if (!studentGradesList || studentGradesList.length === 0) continue;

          const gwa = studentGradesList.reduce((sum: number, g: number) => sum + g, 0) / studentGradesList.length;
          const roundedGwa = Math.round(gwa);
          const studentName = `${enrollment.student.lastName}, ${enrollment.student.firstName}`;

          if (roundedGwa >= 90) {
            advisoryHonors.push({
              id: enrollment.student.id,
              name: studentName,
              grade: gwa,
              honor: roundedGwa >= 98 ? 'Highest Honors' : roundedGwa >= 95 ? 'High Honors' : 'Honors',
              class: advisorySection.name,
            });
          } else if (roundedGwa >= 85) {
            withHonors.push({
              id: enrollment.student.id,
              name: studentName,
              grade: gwa,
              honor: 'With Honors',
              class: advisorySection.name,
            });
          }
        }

        res.json({ advisoryHonors, withHonors, hasAdvisory: true });
      } catch (error) {
        logger.error("Error fetching advisory honors:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // Get mastery level distribution for DepEd bar graph
  router.get(
    "/mastery-distribution",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const { gradeLevel, sectionId } = req.query;

        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
        });

        if (!teacher) {
          res.status(404).json({ message: "Teacher profile not found" });
          return;
        }

        const currentTerm = await resolveCurrentTerm();

        const classAssignmentFilter: any = {
          isActive: true,
          OR: [{ teacherId: teacher.id }, { coverTeacherId: teacher.id }],
        };

        if (sectionId) {
          classAssignmentFilter.sectionId = sectionId as string;
        }

        const currentSYForMastery = await getActiveSchoolYearLabel();

        if (!classAssignmentFilter.schoolYear) {
          classAssignmentFilter.schoolYear = currentSYForMastery;
        }

        const classAssignments = await prisma.classAssignment.findMany({
          where: classAssignmentFilter,
          include: {
            section: true,
            subject: true,
            grades: {
              where: { term: currentTerm as Term },
            },
          },
        });

        const filteredAssignments = gradeLevel
          ? classAssignments.filter((ca: any) => ca.section.gradeLevel === gradeLevel)
          : classAssignments;

        // Distribution is per learner, not per grade row. A learner taught two
        // subjects by this teacher used to be counted twice (e.g. 46 learners
        // showing as 72 "students"). Each learner gets one rating: their term
        // average across this teacher's subjects, matching the advisory GWA.
        const learnerGrades = new Map<string, number[]>();
        let gradeRecordCount = 0;
        for (const ca of filteredAssignments) {
          if (isHomeroomGuidanceSubjectCode(ca.subject?.code)) continue;
          for (const g of ca.grades) {
            if (g.quarterlyGrade === null) continue;
            gradeRecordCount += 1;
            const list = learnerGrades.get(g.studentId);
            if (list) list.push(g.quarterlyGrade);
            else learnerGrades.set(g.studentId, [g.quarterlyGrade]);
          }
        }

        const learnerRatings = [...learnerGrades.values()].map(
          (list) => list.reduce((sum, value) => sum + value, 0) / list.length,
        );

        const distribution = {
          outstanding: learnerRatings.filter((g) => g >= 90).length,
          verySatisfactory: learnerRatings.filter((g) => g >= 80 && g < 90).length,
          satisfactory: learnerRatings.filter((g) => g >= 75 && g < 80).length,
          fairlySatisfactory: learnerRatings.filter((g) => g >= 65 && g < 75).length,
          didNotMeet: learnerRatings.filter((g) => g < 65).length,
        };

        const allSections = await prisma.classAssignment.findMany({
          where: {
            schoolYear: currentSYForMastery,
            isActive: true,
            OR: [{ teacherId: teacher.id }, { coverTeacherId: teacher.id }],
          },
          include: { section: true, subject: true },
          distinct: ['sectionId'],
        });

        const gradeLevels = [...new Set(allSections.map((ca: any) => ca.section.gradeLevel))];
        const sections = allSections.map((ca: any) => ({
          id: ca.section.id,
          name: ca.section.name,
          gradeLevel: ca.section.gradeLevel,
          program: ca.section.program,
        }));

        res.json({
          distribution,
          totalStudents: learnerRatings.length,
          totalGrades: gradeRecordCount,
          filters: {
            gradeLevels,
            sections,
          },
        });
      } catch (error) {
        logger.error("Error fetching mastery distribution:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // GET /api/grades/transmutation-table â€” public read-only endpoint for frontend transmutation
  router.get("/transmutation-table", async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const table = await getTransmutationTable();
      res.json(table);
    } catch (err: any) {
      logger.error("Error fetching transmutation table:", err);
      res.status(500).json({ message: "Failed to fetch transmutation table" });
    }
  });
}

