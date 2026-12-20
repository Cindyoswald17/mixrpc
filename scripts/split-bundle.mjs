// Split bundle.js into text parts small enough for the GitHub connector
// (a single 6.1 MB bundle.js push is rejected with HTTP 413).
// loader.js fetches the parts, concatenates them, and runs the result.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";

const PART_CHARS = 1_600_000;
const src = readFileSync(new URL("../bundle.js", import.meta.url), "utf8");
const outDir = new URL("../bundle/", import.meta.url);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const parts = [];
for (let i = 0; i < src.length; i += PART_CHARS) parts.push(src.slice(i, i + PART_CHARS));
parts.forEach((part, i) => {
  const name = `part-${String(i + 1).padStart(2, "0")}.txt`;
  writeFileSync(new URL(name, outDir), part);
  console.log(name, part.length, "chars");
});
const sha256 = createHash("sha256").update(src).digest("hex");
writeFileSync(new URL("parts.json", outDir), JSON.stringify({ parts: parts.length, chars: src.length, sha256 }) + "\n");
console.log("sha256", sha256);
console.log("total", src.length, "chars in", parts.length, "parts");
