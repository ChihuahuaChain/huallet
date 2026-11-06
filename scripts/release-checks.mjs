// Checks shared by the release scripts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const RELEASE_CERT_SHA256 = "a16c15eaf77573342454c9a75b02a21a16bca917e4db44db2d57eaf2fc881a70";

const git = (root, ...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

export function assertCleanTree(root) {
  const dirty = git(root, "status", "--porcelain");
  if (dirty) throw new Error(`Refusing to release from a dirty tree:\n${dirty}`);
}

/** A version not tagged yet is fine; a tagged one must be built from its tag. */
export function assertHeadMatchesTag(root, version) {
  const head = git(root, "rev-parse", "HEAD");
  for (const tag of [`v${version}`, `v${version}-android`]) {
    let commit;
    try {
      commit = git(root, "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`);
    } catch {
      continue;
    }
    if (commit !== head) throw new Error(`HEAD ${head} is not tag ${tag} (${commit})`);
  }
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export const sidecarLine = (hex, apk) => `${hex}  ${basename(apk)}\n`;

export async function assertSidecar(apk) {
  const sidecar = `${apk}.sha256`;
  if (!existsSync(sidecar)) throw new Error(`${sidecar} not found`);
  if (readFileSync(sidecar, "utf8") !== sidecarLine(await sha256File(apk), apk)) {
    throw new Error(`${apk} does not match ${sidecar}`);
  }
}

/** Every signer `apksigner verify --print-certs` reports must carry the expected certificate. */
export function assertSigner(output, expected = RELEASE_CERT_SHA256) {
  const digests = [...output.matchAll(/^Signer\b.*certificate SHA-256 digest: ([0-9a-f]{64})$/gm)].map((m) => m[1]);
  if (!digests.length) throw new Error("apksigner reported no signer certificate");
  const other = digests.find((d) => d !== expected);
  if (other) throw new Error(`APK is signed by ${other}, expected ${expected}`);
}

function findApksigner() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("ANDROID_HOME is not set: apksigner is needed to verify the APK");
  const tools = join(sdk, "build-tools");
  const versions = existsSync(tools) ? readdirSync(tools).filter((v) => existsSync(join(tools, v, "apksigner"))) : [];
  const newest = versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  if (!newest) throw new Error(`apksigner not found under ${tools}`);
  return join(tools, newest, "apksigner");
}

export function verifyApkSigner(apk, expected = RELEASE_CERT_SHA256) {
  const env = { ...process.env };
  if (env.JAVA_HOME) env.PATH = `${join(env.JAVA_HOME, "bin")}:${env.PATH}`;
  assertSigner(execFileSync(findApksigner(), ["verify", "--print-certs", "-v", apk], { encoding: "utf8", env }), expected);
}
