/**
 * Environment variable validation.
 * Runs at startup — crashes the process if required vars are missing.
 */

import { validateServiceEnv } from "./services";

/**
 * Grading-classification rollout mode.
 *
 * - LEGACY: current behavior; subject type + GradingConfig only (default).
 * - DUAL:   compute legacy and profile weights, return legacy, log mismatches.
 * - ATLAS:  profile weights are authoritative with legacy fallback.
 *
 * Track A only parses the value; Track B wires the resolver. Defaulting to
 * LEGACY keeps existing grading behavior unchanged until ATLAS is ready.
 */
export const SUBJECT_CLASSIFICATION_MODES = ["LEGACY", "DUAL", "ATLAS"] as const;
export type SubjectClassificationMode = (typeof SUBJECT_CLASSIFICATION_MODES)[number];

export function parseSubjectClassificationMode(
  value: string | undefined,
): SubjectClassificationMode {
  const raw = (value ?? "").trim();
  if (!raw) return "LEGACY";

  const normalized = raw.toUpperCase();
  if ((SUBJECT_CLASSIFICATION_MODES as readonly string[]).includes(normalized)) {
    return normalized as SubjectClassificationMode;
  }

  throw new Error(
    `[FATAL] Invalid SUBJECT_CLASSIFICATION_MODE "${raw}". ` +
      `Expected one of: ${SUBJECT_CLASSIFICATION_MODES.join(", ")}. ` +
      `Unset it (defaults to LEGACY) or use one of the values above.`,
  );
}

export function getSubjectClassificationMode(): SubjectClassificationMode {
  return parseSubjectClassificationMode(process.env.SUBJECT_CLASSIFICATION_MODE);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`\n[FATAL] Missing required environment variable: ${name}`);
    console.error(`Add it to server/.env or set it in your environment.\n`);
    process.exit(1);
  }
  return value;
}

/**
 * Validate all required environment variables.
 * Call this once at server startup, before any other code runs.
 */
export function validateEnv(): void {
  requireEnv("JWT_SECRET");
  requireEnv("DATABASE_URL");

  const jwtSecret = process.env.JWT_SECRET!;
  if (jwtSecret.length < 32) {
    console.warn(`[WARN] JWT_SECRET is only ${jwtSecret.length} characters. Recommended: 64+ characters.`);
  }
  if (jwtSecret === "fallback-secret") {
    console.error("\n[FATAL] JWT_SECRET is set to the insecure default 'fallback-secret'.");
    console.error("Generate a secure secret: node -e \"console.log(require('crypto').randomBytes(64).toString('hex'))\"\n");
    process.exit(1);
  }

  // School-scoped vars are required in every environment. There are no
  // compiled-in defaults; a missing value must stop the app before sync.
  const schoolVars = [
    "ENROLLPRO_SCHOOL_YEAR_ID",
    "ATLAS_SCHOOL_ID",
    "ATLAS_SCHOOL_YEAR_ID",
  ];
  const missing = schoolVars.filter((v) => !process.env[v]);
  if (missing.length > 0) {
    console.error("\n[FATAL] Missing school-scoped environment variables:");
    for (const v of missing) {
      console.error(`  - ${v}`);
    }
    console.error("\nSet these in server/.env. Each school deployment MUST have its own values.");
    console.error("Wrong values = wrong students silently synced.\n");
    process.exit(1);
  }

  // Subject-classification rollout mode. Invalid values must stop the app
  // before it serves any grade with the wrong weights.
  try {
    getSubjectClassificationMode();
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }

  // Microservice URLs: EnrollPro and ATLAS are required in production.
  // AIMS is required only when AIMS_API_KEY is configured (optional by design).
  // Catch here so a misconfigured deployment exits with one clear line instead
  // of an uncaught stack trace in the PM2 log.
  try {
    validateServiceEnv();
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }

  // Defense in depth: JWT_SECRET is already required above, but CSRF tokens must
  // never fall back to a literal secret.
  if (!process.env.CSRF_SECRET && !process.env.JWT_SECRET) {
    console.error("\n[FATAL] CSRF_SECRET or JWT_SECRET must be set.");
    console.error("CSRF tokens must be signed with a real secret.\n");
    process.exit(1);
  }
}

/**
 * Get the JWT secret. Crashes if not set.
 */
export function getJwtSecret(): string {
  return requireEnv("JWT_SECRET");
}

/**
 * Check if running in production mode.
 */
export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * Check if running in development mode.
 */
export function isDevelopment(): boolean {
  return process.env.NODE_ENV !== "production";
}


