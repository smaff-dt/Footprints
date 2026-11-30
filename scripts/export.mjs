// Packs the code to share with others into footprints-<version>.zip: the
// files tracked by git, without the working notes (docs/HANDOFF*.md) and
// without the history. The extension zip is added when it exists.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

const { app } = JSON.parse(readFileSync("app.config.json", "utf8"));
const out = `footprints-${app.version}.zip`;
const ext = `footprints-extension-${JSON.parse(readFileSync("extension/manifest.json", "utf8")).version}.zip`;
rmSync(out, { force: true });
const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => f && !/^docs\/HANDOFF/.test(f));
execFileSync("sh", ["-c", `rm -rf .export && mkdir -p .export/footprints && git archive HEAD ${files.map((f) => `'${f}'`).join(" ")} | tar -x -C .export/footprints${existsSync(ext) ? ` && cp ${ext} .export/footprints/` : ""} && cd .export && zip -qrX ../${out} footprints && cd .. && rm -rf .export`], { stdio: "inherit" });
console.log(`${out} ready (${files.length} files, no working notes, no history)`);
