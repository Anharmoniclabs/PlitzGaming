import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { optimizeWeb } from './optimize-web.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = spawnSync(process.env.CARGO || "cargo", [
  "build", "--locked", "--release", "--package", "engine-web",
  "--target", "wasm32-unknown-unknown", "--message-format=json-render-diagnostics",
], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 8 * 1024 * 1024 });

if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

// Cargo reports the actual artifact path, including user-specified output directories.
const records = build.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
const artifact = records.find(record => record.reason === "compiler-artifact" &&
  record.target.name === "engine_web" && record.target.crate_types.includes("cdylib"));
const modulePath = artifact?.filenames.find(file => file.endsWith(".wasm"));
if (!modulePath) throw new Error("Cargo completed without emitting the engine-web WASM module.");

const site = join(root, "site");
const staging = mkdtempSync(join(site, ".engine-build-"));
try {
  const staged = join(staging, "engine.wasm");
  optimizeWeb(modulePath, staged);
  chmodSync(staged, 0o644);
  renameSync(staged, join(site, "engine.wasm"));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
console.log("Updated site/engine.wasm");
