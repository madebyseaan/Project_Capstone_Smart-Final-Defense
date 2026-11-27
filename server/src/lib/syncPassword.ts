import { randomBytes } from "crypto";

export interface SyncPassword {
  password: string;
  source: "env" | "random";
}

/**
 * Resolve the password used for teacher accounts created by EnrollPro sync.
 *
 * - `DEFAULT_SYNC_PASSWORD` set  -> use it.
 * - unset/blank                  -> cryptographically random, never logged.
 *
 * There is intentionally no `password123` fallback. Synced teachers authenticate
 * through EnrollPro JIT login or an admin-issued reset.
 */
export function resolveSyncPassword(env: NodeJS.ProcessEnv = process.env): SyncPassword {
  const configured = (env.DEFAULT_SYNC_PASSWORD ?? "").trim();
  if (configured.length > 0) {
    return { password: configured, source: "env" };
  }
  return { password: randomBytes(32).toString("hex"), source: "random" };
}
