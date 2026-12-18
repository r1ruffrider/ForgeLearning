// Prints the sha256 of every content/notices/*.md over its exact committed bytes (C9 b). Used to generate
// content/notices/index.ts; the test recomputes and compares. Written 2026-12-13 (UTC+3).
import crypto from "node:crypto";
import fs from "node:fs";
const dir = new URL("../content/notices/", import.meta.url);
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
  console.log(f.replace(/\.md$/, ""), crypto.createHash("sha256").update(fs.readFileSync(new URL(f, dir))).digest("hex"));
}
