/**
 * CSRF secret resolution.
 *
 * Kept separate from middleware/csrf.ts so unit tests can import it without
 * pulling in Express/token/Prisma side effects.
 */
export function getCsrfSecret(): string {
  const secret = process.env.CSRF_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("[FATAL] CSRF_SECRET or JWT_SECRET must be set.");
  }
  return secret;
}
