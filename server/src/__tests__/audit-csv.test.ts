import { describe, expect, it } from "vitest";
import { escapeCsvCell } from "../lib/auditCsv";

describe("escapeCsvCell", () => {
  it("doubles quotes", () => {
    expect(escapeCsvCell('Rizal "Jr"')).toBe('Rizal ""Jr""');
  });

  it("flattens embedded newlines so one event stays one row", () => {
    expect(escapeCsvCell("line 1\nline 2\r\nline 3")).toBe("line 1 line 2 line 3");
  });

  it("neutralizes spreadsheet formulas", () => {
    expect(escapeCsvCell("=HYPERLINK('http://x')")).toBe("'=HYPERLINK('http://x')");
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("-1-1")).toBe("'-1-1");
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });

  it("leaves normal values unchanged", () => {
    expect(escapeCsvCell("Jose Rizal")).toBe("Jose Rizal");
    expect(escapeCsvCell(123)).toBe("123");
    expect(escapeCsvCell(null)).toBe("");
  });
});
