// Generate onto_ic/src/generated.telora from onto_ic/ic.onto using the platform compiler script.
// Usage: node onto_ic/scripts/generate.mjs [--reuse-lower]

import { execFileSync } from "node:child_process";
import path from "node:path";

const IC_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PLATFORM_SCRIPT = path.resolve(IC_ROOT, "../onto/scripts/compile_model.mjs");
const args = [
  PLATFORM_SCRIPT,
  "--input", path.join(IC_ROOT, "ic.onto"),
  "--out", path.join(IC_ROOT, "src", "generated.telora"),
  "--extra-meta", path.join(IC_ROOT, "extra_meta.json"),
  "--catalog", path.resolve(IC_ROOT, "../model_ic/data/source_catalog.json"),
];
if (process.argv.includes("--reuse-lower")) {
  args.push("--reuse-lower");
}
execFileSync(process.execPath, args, { stdio: "inherit" });
