/**
 * enrollproAuthErrors.ts
 *
 * Classification of rejected EnrollPro `/auth/login` calls.
 *
 * `fetchJSON` throws `HTTP <status> from <url>: <body>`, so the status and the
 * JSON body are recovered from the message. Kept dependency-free so the rule
 * can be unit-tested without the EnrollPro client's Prisma/HTTP imports.
 */

export type EnrollProAuthErrorClass =
  | { kind: "invalid-credentials" }
  | { kind: "restricted"; message?: string }
  | { kind: "other" };

/**
 * EnrollPro validates the password *before* its portal gate. Verified against
 * the live dev EnrollPro on 2026-12-07:
 *   unknown employee ID + wrong password → 401
 *   existing account + wrong password    → 401
 *   existing account + correct password  → 403 TEACHER_ACCESS_RESTRICTED
 * So a 403 TEACHER_ACCESS_RESTRICTED proves the credentials were correct; only
 * EnrollPro's own portal session is refused (subject teachers without a class
 * advisory or administrative assignment).
 */
export function classifyEnrollProAuthError(message: string): EnrollProAuthErrorClass {
  const status = Number(/^HTTP (\d{3})\b/.exec(message)?.[1] ?? 0);
  if (status === 400 || status === 401) return { kind: "invalid-credentials" };
  if (status !== 403) return { kind: "other" };

  const separator = message.indexOf(": ");
  const body = separator >= 0 ? message.slice(separator + 2) : "";
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { kind: "other" };
  }
  const payload = parsed as { code?: unknown; message?: unknown };
  if (payload?.code !== "TEACHER_ACCESS_RESTRICTED") return { kind: "other" };
  return {
    kind: "restricted",
    message: typeof payload.message === "string" ? payload.message : undefined,
  };
}
