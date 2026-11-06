import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Everything comes from the HEAD commit: untracked files and local edits can't enter the archive.
const git = (...args) => execFileSync("git", args, { cwd: root });
const pkg = JSON.parse(git("show", "HEAD:package.json").toString("utf8"));

const include = [
  "src", "public", "scripts", "e2e/extension.e2e.mjs", "e2e/ledger.e2e.mjs", "extension-assets",
  "index.html", "popup.html", "package.json", "package-lock.json",
  "tsconfig.json", "tsconfig.app.json", "tsconfig.node.json", "vite.config.ts",
  "LICENSE", "NOTICE", "TRADEMARKS.md", "PRIVACY.md", ".gitignore", "docs",
];

const stage = mkdtempSync(join(tmpdir(), "huallet-src-"));
const dir = join(stage, `huallet-${pkg.version}`);
const tar = join(stage, "source.tar");
git("archive", "--format=tar", `--prefix=huallet-${pkg.version}/`, `--output=${tar}`, "HEAD", "--", ...include);
execFileSync("tar", ["-xf", tar, "-C", stage]);
rmSync(tar);
writeFileSync(join(dir, "BUILD.md"), git("show", "HEAD:store/firefox/BUILD.md"));

mkdirSync(join(root, "release"), { recursive: true });
const out = join(root, "release", `huallet-source-${pkg.version}.zip`);
rmSync(out, { force: true });
execFileSync("zip", ["-qr", "-X", out, `huallet-${pkg.version}`], { cwd: stage });
rmSync(stage, { recursive: true, force: true });
console.log(`✓ release/huallet-source-${pkg.version}.zip`);
