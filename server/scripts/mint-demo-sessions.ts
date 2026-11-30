/**
 * scripts/mint-demo-sessions.ts
 *
 * Local verification helper: mints short-lived access tokens for named users so
 * the UI can be checked without their passwords. Writes a JSON file; prints no
 * secrets.
 */

import "dotenv/config";
import fs from "fs";
import { prisma } from "../src/lib/prisma";
import { signAccessToken } from "../src/lib/tokens";

const OUT = "C:/Users/Sean/AppData/Local/Temp/opencode/rollover-rehearsal-2026-11-29/demo-sessions.json";

async function main() {
  const wanted = [
    { key: "owner", first: "JANELLA MARIE", last: "REYES", role: "TEACHER" },
    { key: "substitute", first: "JANELLA MARIE", last: "FERNANDEZ", role: "TEACHER" },
    { key: "admin", first: null, last: null, role: "ADMIN" },
    { key: "mendoza", first: "JOSE GABRIEL", last: "MENDOZA", role: "TEACHER" },
    { key: "ramos", first: "CAMILLE JOY", last: "RAMOS", role: "TEACHER" },
  ];

  const out: Record<string, unknown> = {};

  for (const w of wanted) {
    const user = await prisma.user.findFirst({
      where: {
        role: w.role as any,
        ...(w.first ? { firstName: w.first, lastName: w.last } : {}),
      },
      select: { id: true, username: true, role: true, firstName: true, lastName: true },
    });
    if (!user) {
      console.log(`[mint] missing ${w.key}`);
      continue;
    }
    const token = signAccessToken({ id: user.id, username: user.username, role: user.role });
    out[w.key] = { token, user };
    console.log(`[mint] ${w.key} -> ${user.username} (${user.role})`);
  }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log("[mint] written");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
