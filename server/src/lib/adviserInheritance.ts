/**
 * adviserInheritance.ts — advisory hand-over provenance.
 *
 * EnrollPro owns the advisory assignment. When the sync installs a new adviser
 * (or a departure hands the section to a successor), SMART records who handed
 * the section over so the new adviser can see that the class was inherited.
 *
 * Pure helpers: no database access, easy to regression-test.
 */

export interface AdviserIdentity {
  employeeId: string;
  firstName?: string | null;
  lastName?: string | null;
}

export interface AdviserInheritanceState {
  adviserId: string | null;
  adviserInheritedFromName: string | null;
  adviserInheritedFromEmployeeId: string | null;
  adviserInheritedAt: Date | null;
}

export interface AdviserInheritanceUpdate {
  adviserInheritedFromName: string | null;
  adviserInheritedFromEmployeeId: string | null;
  adviserInheritedAt: Date | null;
}

/** Display name used on the advisory hand-over indicator. */
export function adviserDisplayName(identity: AdviserIdentity): string {
  const name = [identity.firstName, identity.lastName]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" ");
  return name || identity.employeeId;
}

/**
 * Decide the inheritance fields for a section whose adviser is being written.
 *
 * - Adviser unchanged -> null (leave the existing fields untouched).
 * - A -> B: B inherited from A, effective now.
 * - null -> B with a pending source (departure cleared the advisory first):
 *   keep that source and mark the hand-over as complete now.
 * - A -> null: keep A as the pending source so the next EnrollPro assignment
 *   can show who it inherited from.
 */
export function resolveAdviserInheritance(params: {
  previous: AdviserInheritanceState;
  nextAdviserId: string | null;
  previousAdviser: AdviserIdentity | null;
  now: Date;
}): AdviserInheritanceUpdate | null {
  const { previous, nextAdviserId, previousAdviser, now } = params;

  if (previous.adviserId === nextAdviserId) return null;

  if (nextAdviserId !== null) {
    if (previous.adviserId !== null && previousAdviser) {
      return {
        adviserInheritedFromName: adviserDisplayName(previousAdviser),
        adviserInheritedFromEmployeeId: previousAdviser.employeeId,
        adviserInheritedAt: now,
      };
    }

    if (previous.adviserInheritedFromName) {
      return {
        adviserInheritedFromName: previous.adviserInheritedFromName,
        adviserInheritedFromEmployeeId: previous.adviserInheritedFromEmployeeId,
        adviserInheritedAt: now,
      };
    }

    // New assignment with no known predecessor: do not invent an inheritance.
    return {
      adviserInheritedFromName: null,
      adviserInheritedFromEmployeeId: null,
      adviserInheritedAt: null,
    };
  }

  if (previous.adviserId !== null && previousAdviser) {
    return {
      adviserInheritedFromName: adviserDisplayName(previousAdviser),
      adviserInheritedFromEmployeeId: previousAdviser.employeeId,
      adviserInheritedAt: null,
    };
  }

  return null;
}
