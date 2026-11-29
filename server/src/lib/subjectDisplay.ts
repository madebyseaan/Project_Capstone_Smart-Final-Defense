/**
 * subjectDisplay.ts — Single source of truth for canonical DepEd subject names.
 *
 * Used by SF forms (SF1/SF5/SF9/SF10) to map internal subject codes/names
 * to their official DepEd learning-area display names.
 *
 * Internal views (teacher dashboards, audit logs) continue to use `name`.
 */

// Canonical DepEd learning-area names for SF forms
export const DEPED_AREA_NAMES: Record<string, string> = {
  FIL: 'Filipino',
  ENG: 'English',
  MATH: 'Mathematics',
  SCI: 'Science',
  AP: 'Araling Panlipunan',
  ESP: 'Edukasyon sa Pagpapakatao',
  TLE: 'Technology and Livelihood Education (TLE)',
  MAPEH: 'MAPEH',
  MUSIC: 'Music',
  ARTS: 'Arts',
  PE: 'Physical Education',
  HEALTH: 'Health',
  DEVL_READING: 'Developmental Reading',
  SPA_SPEC: 'Special Program in the Arts: Specialization',
  SPS_SPEC: 'Special Program in Sports: Specialization',
  STE_RESEARCH: 'Research',
  STE_ENV_SCI: 'Environmental Science',
  STE_BIOTECH: 'Biotechnology',
  STE_APPLIED_CHEM: 'Applied Chemistry',
  STE_APPLIED_PHYS: 'Applied Physics',
  STE_ROBOTICS: 'Robotics',
};

// Branch codes → parent learning area
export const SF10_GROUP_MAP: Record<string, string> = {
  SCI_BIO: 'SCI', SCI_CHEM: 'SCI', SCI_ES: 'SCI', SCI: 'SCI',
  SCIENCE: 'SCI',
  TLE_AFA: 'TLE', TLE_AFA_EXP: 'TLE',
  TLE_FCS: 'TLE', TLE_FCS_EXP: 'TLE',
  TLE_ICT: 'TLE', TLE_ICT_EXP: 'TLE', TLE: 'TLE',
  MUSIC: 'MAPEH', ARTS: 'MAPEH', PE: 'MAPEH', HEALTH: 'MAPEH', MAPEH: 'MAPEH',
};

// Official SF10 learning-area order (lower = earlier)
export const DEPED_AREA_ORDER: Record<string, number> = {
  FIL: 1, ENG: 2, MATH: 3, SCI: 4, AP: 5, ESP: 6, TLE: 7, MAPEH: 8,
  DEVL_READING: 9, SPA_SPEC: 10, SPS_SPEC: 11,
  STE_RESEARCH: 12, STE_ENV_SCI: 13, STE_BIOTECH: 14,
  STE_APPLIED_CHEM: 15, STE_APPLIED_PHYS: 16, STE_ROBOTICS: 17,
};

// Strip grade digits from a subject code: "SCI_BIO7" → "SCI_BIO"
export function baseSubjectCode(code: string): string {
  return code.toUpperCase().replace(/\d+$/, '').replace(/[^A-Z_]/g, '');
}

// Compute canonical SF display name from any code/name pair
export function computeDisplayName(code: string, name: string): string {
  const base = baseSubjectCode(code);
  if (DEPED_AREA_NAMES[base]) return DEPED_AREA_NAMES[base];
  const group = SF10_GROUP_MAP[base];
  if (group && DEPED_AREA_NAMES[group]) return DEPED_AREA_NAMES[group];
  // Fallback: strip trailing grade from name ("Filipino 7" → "Filipino")
  return name.replace(/\s*\d+$/, '').trim();
}

// True when the code resolves to a mapped DepEd learning area (not the fallback path).
export function isDepedAreaCode(code: string): boolean {
  const base = baseSubjectCode(code);
  if (DEPED_AREA_NAMES[base]) return true;
  const group = SF10_GROUP_MAP[base];
  return Boolean(group && DEPED_AREA_NAMES[group]);
}

/** One subject row as it reaches the SF10 builder (live or merged). */
export interface Sf10AreaSubjectInput {
  subjectCode?: string | null;
  subjectName?: string | null;
  learningAreaCode?: string | null;
  learningAreaLabel?: string | null;
  componentOf?: string | null;
  displayOrder?: number | null;
}

export interface ResolvedSf10Area {
  /** Grouping key for the SF10 row. */
  code: string;
  /** Display label for the SF10 row. */
  name: string;
  /** Sort order (lower first). */
  order: number;
  /** Whether ATLAS metadata decided the row, or the fallback table did. */
  source: "ATLAS" | "FALLBACK";
}

export interface Sf10LearningArea extends ResolvedSf10Area {
  /** Raw subject base codes that fold into this row. */
  subCodes: string[];
}

function nameFallbackKey(name?: string | null): string {
  return String(name ?? "").toUpperCase().replace(/[^A-Z]/g, "");
}

/**
 * Resolve one subject to its SF10 row.
 *
 * Preference order (ATLAS contract first, hardcoded tables only as fallback):
 *   grouping  componentOf → learningAreaCode → SF10_GROUP_MAP → base code
 *   label     learningAreaLabel → DEPED_AREA_NAMES[group/base/parent] → name
 *   order     displayOrder → DEPED_AREA_ORDER[group/base/parent] → 99
 */
export function resolveSf10Area(subject: Sf10AreaSubjectInput): ResolvedSf10Area {
  const base = baseSubjectCode(subject.subjectCode ?? "") || nameFallbackKey(subject.subjectName);
  const component = baseSubjectCode(subject.componentOf ?? "");
  const atlasArea = baseSubjectCode(subject.learningAreaCode ?? "");
  const mappedGroup = SF10_GROUP_MAP[base] ?? "";
  const group = component || atlasArea || mappedGroup || base;
  const parentOrder =
    DEPED_AREA_ORDER[group] ??
    DEPED_AREA_ORDER[base] ??
    (mappedGroup ? DEPED_AREA_ORDER[mappedGroup] : undefined) ??
    99;

  const hasDisplayOrder =
    typeof subject.displayOrder === "number" && Number.isFinite(subject.displayOrder);
  const order = hasDisplayOrder ? (subject.displayOrder as number) : parentOrder;

  const label = subject.learningAreaLabel?.trim();
  const name =
    label ||
    DEPED_AREA_NAMES[group] ||
    DEPED_AREA_NAMES[base] ||
    (mappedGroup ? DEPED_AREA_NAMES[mappedGroup] : undefined) ||
    String(subject.subjectName ?? "").replace(/\s*\d+$/, "").trim() ||
    group;

  const source: ResolvedSf10Area["source"] =
    label || component || atlasArea || hasDisplayOrder ? "ATLAS" : "FALLBACK";

  return { code: group, name, order, source };
}

/**
 * Build the SF10 learning-area rows for one school record.
 *
 * Components that share a group (e.g. MUSIC/ARTS under componentOf "MAPEH")
 * fold into one row. Rows keep the earliest ATLAS order seen for the group so
 * a component's local displayOrder cannot push the parent row down the form.
 */
export function buildSf10LearningAreas(
  subjects: Sf10AreaSubjectInput[],
): Sf10LearningArea[] {
  const areas = new Map<string, Sf10LearningArea>();

  for (const subject of subjects) {
    const resolved = resolveSf10Area(subject);
    const rawCode = baseSubjectCode(subject.subjectCode ?? "") || nameFallbackKey(subject.subjectName);
    const existing = areas.get(resolved.code);

    if (!existing) {
      areas.set(resolved.code, {
        code: resolved.code,
        name: resolved.name,
        order: resolved.order,
        source: resolved.source,
        subCodes: rawCode ? [rawCode] : [],
      });
      continue;
    }

    if (rawCode && !existing.subCodes.includes(rawCode)) existing.subCodes.push(rawCode);
    existing.order = Math.min(existing.order, resolved.order);
    if (resolved.source === "ATLAS" && resolved.name) {
      existing.name = resolved.name;
      existing.source = "ATLAS";
    }
  }

  return Array.from(areas.values()).sort(
    (a, b) => a.order - b.order || a.name.localeCompare(b.name),
  );
}

// Grade-qualified canonical name for internal lists (remedial tracker, certificates):
// "Science" + GRADE_7 → "Science 7", "TLE" + GRADE_8 → "TLE 8".
export function computeGradeQualifiedName(
  displayName: string,
  gradeLevel: string | null | undefined,
): string {
  const grade = (gradeLevel ?? '').replace(/^GRADE_/, '').trim();
  if (!grade || /\d$/.test(displayName)) return displayName;
  return `${displayName} ${grade}`;
}

// Remedial rows always use the grade-qualified canonical DepEd area name.
export function computeRemedialSubjectName(
  code: string,
  name: string,
  gradeLevel: string | null | undefined,
): string {
  return computeGradeQualifiedName(computeDisplayName(code, name), gradeLevel);
}
