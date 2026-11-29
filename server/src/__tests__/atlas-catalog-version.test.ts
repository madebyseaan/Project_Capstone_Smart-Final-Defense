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

  it("rejects missing, unknown, and non-string versions", () => {
    expect(isSupportedAtlasCatalogVersion(null)).toBe(false);
    expect(isSupportedAtlasCatalogVersion(undefined)).toBe(false);
    expect(isSupportedAtlasCatalogVersion("")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("2025.9")).toBe(false);
    expect(isSupportedAtlasCatalogVersion("2026.2")).toBe(false);
    expect(isSupportedAtlasCatalogVersion(2026.1)).toBe(false);
  });
});
