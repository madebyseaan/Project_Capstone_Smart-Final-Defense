import { describe, it, expect } from "vitest";
import { resolveSyncPassword } from "../lib/syncPassword";

describe("resolveSyncPassword", () => {
  it("uses DEFAULT_SYNC_PASSWORD when configured", () => {
    const result = resolveSyncPassword({ DEFAULT_SYNC_PASSWORD: "strong-secret" } as NodeJS.ProcessEnv);

    expect(result).toEqual({ password: "strong-secret", source: "env" });
  });

  it("trims a configured password", () => {
    const result = resolveSyncPassword({ DEFAULT_SYNC_PASSWORD: "  strong-secret  " } as NodeJS.ProcessEnv);

    expect(result.password).toBe("strong-secret");
  });

  it("generates a random password when the env var is missing", () => {
    const result = resolveSyncPassword({} as NodeJS.ProcessEnv);

    expect(result.source).toBe("random");
    expect(result.password).toMatch(/^[a-f0-9]{64}$/);
    expect(result.password).not.toBe("password123");
  });

  it("generates a random password when the env var is blank", () => {
    const result = resolveSyncPassword({ DEFAULT_SYNC_PASSWORD: "   " } as NodeJS.ProcessEnv);

    expect(result.source).toBe("random");
    expect(result.password).toMatch(/^[a-f0-9]{64}$/);
  });

  it("generates a different password on each call", () => {
    const first = resolveSyncPassword({} as NodeJS.ProcessEnv);
    const second = resolveSyncPassword({} as NodeJS.ProcessEnv);

    expect(first.password).not.toBe(second.password);
  });
});
