// Packs the browser extension into footprints-extension-<version>.zip, for
// people who install it without the repository (see "Install the extension").
// Uses the `zip` command (macOS and Linux have it).
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

const { version } = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
const out = `footprints-extension-${version}.zip`;
rmSync(out, { force: true });
// The files sit in a "footprints-extension" folder inside the zip, so unzipping gives one folder to choose.
execFileSync("sh", ["-c", `rm -rf .pack && mkdir -p .pack && cp -R extension .pack/footprints-extension && cd .pack && zip -qrX ../${out} footprints-extension -x '*/.*' && cd .. && rm -rf .pack`], { stdio: "inherit" });
console.log(`${out} ready`);
