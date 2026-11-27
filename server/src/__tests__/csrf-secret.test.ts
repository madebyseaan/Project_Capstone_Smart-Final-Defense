import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getCsrfSecret } from "../lib/csrfSecret";

const ORIGINAL = {
  CSRF_SECRET: process.env.CSRF_SECRET,
  JWT_SECRET: process.env.JWT_SECRET,
};

function restore(): void {
  if (ORIGINAL.CSRF_SECRET === undefined) delete process.env.CSRF_SECRET;
  else process.env.CSRF_SECRET = ORIGINAL.CSRF_SECRET;
  if (ORIGINAL.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = ORIGINAL.JWT_SECRET;
}

describe("getCsrfSecret", () => {
  beforeEach(() => {
    delete process.env.CSRF_SECRET;
    delete process.env.JWT_SECRET;
  });

  afterEach(restore);

  it("prefers CSRF_SECRET", () => {
    process.env.CSRF_SECRET = "csrf-secret";
    process.env.JWT_SECRET = "jwt-secret";

    expect(getCsrfSecret()).toBe("csrf-secret");
  });

  it("falls back to JWT_SECRET", () => {
    process.env.JWT_SECRET = "jwt-secret";

    expect(getCsrfSecret()).toBe("jwt-secret");
  });

  it("throws when neither secret is configured", () => {
    expect(() => getCsrfSecret()).toThrow(/FATAL.*CSRF_SECRET or JWT_SECRET/);
  });

  it("never returns the legacy fallback literal", () => {
    process.env.JWT_SECRET = "jwt-secret";

    expect(getCsrfSecret()).not.toBe("csrf-fallback-secret");
  });
});
