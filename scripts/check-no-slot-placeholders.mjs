// Release guard for placeholder copy (Natalia O-4 / Elena SF-4). Written 2026-12-13 16:27 (UTC+3).
// The confirmation email (lib/waitlist-email.ts) carries "[SLOT ...]" placeholders until Julieta's approved copy (RG-4, J7)
// replaces them. This check fails (exit 1) when any "[SLOT" is left in shipped source: app/, components/, content/, lib/
// (.ts, .tsx, .md, .json; test files are not scanned). It prints file:line only, never the line.
//
// When it runs (so it never blocks day-to-day work while the placeholders legitimately exist):
//   - automatically as part of "prebuild", but only when VERCEL_ENV=production (same switch as check-from-domain.mjs);
//   - on demand: "npm run check:release" (passes --release), which is the release-checklist step for RG-4;
//   - WAITLIST_CHECK_SLOTS=1 also turns it on.
// Otherwise it only reports how many placeholders remain and exits 0.
// SLOT_CHECK_ROOT overrides the directory to scan (used by the test with a fixture).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// "[SLOT" followed by a space or colon, as in "[SLOT RG-4: ..." or "[SLOT: ...". This does not match the code identifier
// "[SLOT_BODY, ..." (an array literal that uses the SLOT_ constants).
const MARK = /\[SLOT[ :]/;
const DIRS = ["app", "components", "content", "lib"];
const EXT = /\.(ts|tsx|md|json)$/;
const SKIP = /\.(test|cases)\./;

export function findSlotPlaceholders(root) {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== ".next") walk(full); continue; }
      if (!EXT.test(e.name) || SKIP.test(e.name)) continue;
      fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => { if (MARK.test(line)) hits.push(path.relative(root, full) + ":" + (i + 1)); });
    }
  };
  for (const d of DIRS) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  return hits;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.env.SLOT_CHECK_ROOT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const enforce = process.env.VERCEL_ENV === "production" || process.env.WAITLIST_CHECK_SLOTS === "1" || process.argv.includes("--release");
  const hits = findSlotPlaceholders(root);
  if (hits.length && enforce) {
    console.error("[check-no-slot-placeholders] " + hits.length + " placeholder(s) left, release blocked (RG-4): " + hits.join(", "));
    process.exit(1);
  }
  console.log("[check-no-slot-placeholders] " + (enforce ? "release check passed: none left" : hits.length + " placeholder(s) remain; not enforced in this build (set VERCEL_ENV=production, or run npm run check:release)"));
}
