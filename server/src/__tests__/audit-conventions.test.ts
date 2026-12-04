/**
 * audit-conventions.test.ts — Static guard for the actor-name convention.
 *
 * An audit call must never set firstName from a username/employee ID. That was
 * the cause of rows named "ADMIN"/"REGISTRAR" or "1234502". Because there are
 * ~140 call sites, a source scan is the cheapest regression guard.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "..");

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

const PATTERNS = [
  /firstName:\s*[^,\n]*\.username\b/,
  /firstName:\s*username\b/,
];

describe("audit actor-name convention", () => {
  it("never passes a username as firstName", () => {
    const violations: string[] = [];
    for (const file of walk(SRC)) {
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, index) => {
        if (PATTERNS.some((pattern) => pattern.test(line))) {
          violations.push(`${path.relative(SRC, file).replace(/\\/g, "/")}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
