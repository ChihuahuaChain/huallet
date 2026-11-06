// Builds the signed release APK into release/:
//   npm run release:android
// Needs JAVA_HOME / ANDROID_HOME, and the keystore described in android/app/build.gradle.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertCleanTree, assertHeadMatchesTag, sha256File, sidecarLine, verifyApkSigner } from "./release-checks.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const gradle = readFileSync(join(root, "android/app/build.gradle"), "utf8");
const [maj, min, pat] = version.split(".").map(Number);
const code = maj * 10000 + min * 100 + pat;
if (!gradle.includes(`versionName "${version}"`) || !gradle.includes(`versionCode ${code}`)) {
  throw new Error(`android/app/build.gradle must have versionName "${version}" and versionCode ${code}`);
}

assertCleanTree(root);
assertHeadMatchesTag(root, version);

const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
run("node", ["scripts/build-mobile.mjs"]);
run("npx", ["cap", "sync", "android"]);
run("./gradlew", ["clean", "testReleaseUnitTest", "assembleRelease"], join(root, "android"));

const built = join(root, "android/app/build/outputs/apk/release/app-release.apk");
verifyApkSigner(built);
const out = join(root, "release", `huallet-android-${version}.apk`);
mkdirSync(dirname(out), { recursive: true });
copyFileSync(built, out);
const line = sidecarLine(await sha256File(out), out);
writeFileSync(`${out}.sha256`, line);
console.log(`✓ ${out}\n  sha256 ${line}`);
