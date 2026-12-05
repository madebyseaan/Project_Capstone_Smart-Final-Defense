/**
 * atlas-catalog-version.test.ts — H7.
 * One registry controls which ATLAS catalog versions are ingested.
 */

import { describe, it, expect } from "vitest";
import {
  SUPPORTED_ATLAS_CATALOG_VERSIONS,
  isSupportedAtlasCatalogVersion,
} from "../schemas/atlasSubject";

describe("ATLAS catalog version registry", () => {
  it("supports the current catalog version", () => {
    expect(SUPPORTED_ATLAS_CATALOG_VERSIONS).toContain("2026.1");
    expect(isSupportedAtlasCatalogVersion("2026.1")).toBe(true);
  });

  it("tolerates surrounding whitespace", () => {
    expect(isSupportedAtlasCatalogVersion(" 2026.1 ")).toBe(true);
  });

  it("supports the derived catalog hash", () => {
    expect(isSupportedAtlasCatalogVersion("c27-a4dc6d54174c")).toBe(true);
    expect(isSupportedAtlasCatalogVersion(" c27-a4dc6d54174c ")).toBe(true);
    expect(isSupportedAtlasCatalogVersion("C27-A4DC6D54174C")).toBe(true);
  });

  it("rejects missing, unknown, malformed, and non-string versions", () => {
    expect(isSupportedAtlasCatalogVersion(null)).toBe(false);
    expect(isSupportedAtlasCatalogVersion(undefined)).toBe(false);
    expect(isSupportedAtlasCatalogVersion("")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("2025.9")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("2026.2")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("c27-nothex")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("c27-a4dc6d54174")).toBe(false);
    expect(isSupportedAtlasCatalogVersion(2026.1)).toBe(false);
  });
});
