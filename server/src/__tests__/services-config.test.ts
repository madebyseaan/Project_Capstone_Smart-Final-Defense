import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getAimsBaseUrl,
  getAimsBaseUrlOrThrow,
  getAtlasBaseUrl,
  getEnrollProBaseUrl,
  isKnownDevHost,
  resetServiceWarningsForTests,
  validateServiceEnv,
} from "../config/services";

const ENV_KEYS = [
  "NODE_ENV",
  "ENROLLPRO_URL",
  "ENROLLPRO_BASE_URL",
  "ATLAS_URL",
  "ATLAS_BASE_URL",
  "AIMS_URL",
  "AIMS_BASE_URL",
  "AIMS_API_KEY",
] as const;

const ORIGINAL: Record<string, string | undefined> = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]]),
);

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (ORIGINAL[key] === undefined) delete process.env[key];
    else process.env[key] = ORIGINAL[key];
  }
}

describe("config/services", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearEnv();
    resetServiceWarningsForTests();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    restoreEnv();
    warnSpy.mockRestore();
    resetServiceWarningsForTests();
  });

  describe("development defaults", () => {
    it("returns the legacy defaults when env is unset", () => {
      process.env.NODE_ENV = "development";

      expect(getEnrollProBaseUrl()).toBe("https://dev-jegs.buru-degree.ts.net/api");
      expect(getAtlasBaseUrl()).toBe("https://njgrm.buru-degree.ts.net/api/v1");
      expect(getAimsBaseUrl()).toBe("http://100.92.245.14:5000/api/v1");
    });

    it("warns once per service for dev defaults", () => {
      process.env.NODE_ENV = "development";

      getEnrollProBaseUrl();
      getEnrollProBaseUrl();

      const enrollProWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("ENROLLPRO_URL not set"),
      );
      expect(enrollProWarnings).toHaveLength(1);
    });
  });

  describe("production fail-fast", () => {
    it("throws when EnrollPro is unset", () => {
      process.env.NODE_ENV = "production";

      expect(() => getEnrollProBaseUrl()).toThrow(/FATAL.*ENROLLPRO_URL/);
    });

    it("throws when ATLAS is unset", () => {
      process.env.NODE_ENV = "production";
      process.env.ENROLLPRO_URL = "https://enrollpro.example.com/api";

      expect(() => getAtlasBaseUrl()).toThrow(/FATAL.*ATLAS_URL/);
    });

    it("allows AIMS to be unset when AIMS_API_KEY is absent", () => {
      process.env.NODE_ENV = "production";

      expect(getAimsBaseUrl()).toBeNull();
      expect(() => getAimsBaseUrlOrThrow()).toThrow(/AIMS is not configured/);
    });

    it("throws when AIMS_API_KEY is set but the URL is missing", () => {
      process.env.NODE_ENV = "production";
      process.env.AIMS_API_KEY = "dummy-key";

      expect(() => getAimsBaseUrl()).toThrow(/FATAL.*AIMS_URL/);
    });

    it("passes startup validation when all required values are set", () => {
      process.env.NODE_ENV = "production";
      process.env.ENROLLPRO_URL = "https://enrollpro.example.com/api";
      process.env.ATLAS_URL = "https://atlas.example.com/api/v1";
      process.env.AIMS_URL = "https://aims.example.com/api/v1";

      expect(() => validateServiceEnv()).not.toThrow();
    });
  });

  describe("precedence and normalization", () => {
    it("prefers *_URL over *_BASE_URL", () => {
      process.env.NODE_ENV = "development";
      process.env.ENROLLPRO_URL = "https://primary.example.com/api/";
      process.env.ENROLLPRO_BASE_URL = "https://legacy.example.com/api";

      expect(getEnrollProBaseUrl()).toBe("https://primary.example.com/api");
    });

    it("treats empty and whitespace values as missing", () => {
      process.env.NODE_ENV = "development";
      process.env.ENROLLPRO_URL = "   ";
      process.env.ENROLLPRO_BASE_URL = "";

      expect(getEnrollProBaseUrl()).toBe("https://dev-jegs.buru-degree.ts.net/api");
    });

    it("strips trailing slashes", () => {
      process.env.NODE_ENV = "development";
      process.env.ATLAS_URL = "https://atlas.example.com/api/v1///";

      expect(getAtlasBaseUrl()).toBe("https://atlas.example.com/api/v1");
    });
  });

  describe("known dev hosts", () => {
    it("detects known development hosts", () => {
      expect(isKnownDevHost("https://dev-jegs.buru-degree.ts.net/api")).toBe(true);
      expect(isKnownDevHost("http://127.0.0.1:5999/api")).toBe(true);
      expect(isKnownDevHost("http://100.92.245.14:5000/api/v1")).toBe(true);
      expect(isKnownDevHost("https://njgrm.buru-degree.ts.net/api/v1")).toBe(false);
      expect(isKnownDevHost("not a url")).toBe(false);
    });

    it("warns once when a production URL points at a known dev host", () => {
      process.env.NODE_ENV = "production";
      process.env.ENROLLPRO_URL = "https://dev-jegs.buru-degree.ts.net/api";
      process.env.ATLAS_URL = "https://atlas.example.com/api/v1";
      delete process.env.AIMS_API_KEY;

      getEnrollProBaseUrl();
      getEnrollProBaseUrl();

      const devHostWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("known development host"),
      );
      expect(devHostWarnings).toHaveLength(1);
    });

    it("does not warn for njgrm in production", () => {
      process.env.NODE_ENV = "production";
      process.env.ENROLLPRO_URL = "https://njgrm.buru-degree.ts.net/api/v1";
      process.env.ATLAS_URL = "https://njgrm.buru-degree.ts.net/api/v1";
      delete process.env.AIMS_API_KEY;

      getEnrollProBaseUrl();
      getAtlasBaseUrl();

      const devHostWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("known development host"),
      );
      expect(devHostWarnings).toHaveLength(0);
    });
  });
});
