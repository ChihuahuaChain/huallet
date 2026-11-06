import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertCleanTree, assertHeadMatchesTag, assertSidecar, assertSigner, RELEASE_CERT_SHA256, sha256File, sidecarLine } from "./release-checks.mjs";

let dir;
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: dir, stdio: "ignore" });
const commit = (name) => {
  writeFileSync(join(dir, name), name);
  git("add", name);
  git("commit", "-qm", name);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "release-checks-"));
  git("init", "-q");
  commit("a");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("source state", () => {
  it("refuses modified and untracked files", () => {
    assertCleanTree(dir);
    writeFileSync(join(dir, "new"), "x");
    expect(() => assertCleanTree(dir)).toThrow(/dirty/);
    rmSync(join(dir, "new"));
    writeFileSync(join(dir, "a"), "changed");
    expect(() => assertCleanTree(dir)).toThrow(/dirty/);
  });

  it("accepts an untagged version or HEAD at its tag, and refuses HEAD elsewhere", () => {
    assertHeadMatchesTag(dir, "1.0.0");
    git("tag", "v1.0.0");
    assertHeadMatchesTag(dir, "1.0.0");
    commit("b");
    expect(() => assertHeadMatchesTag(dir, "1.0.0")).toThrow(/not tag v1\.0\.0/);
    assertHeadMatchesTag(dir, "1.0.1");
    git("tag", "v1.0.1-android", "HEAD~1");
    expect(() => assertHeadMatchesTag(dir, "1.0.1")).toThrow(/not tag v1\.0\.1-android/);
  });
});

describe("APK checks", () => {
  const signer = (hex) => `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate DN: CN=x\nSigner #1 certificate SHA-256 digest: ${hex}\nSigner #1 certificate MD5 digest: 00\n`;

  it("accepts only the expected signer", () => {
    assertSigner(signer(RELEASE_CERT_SHA256));
    expect(() => assertSigner(signer("0".repeat(64)))).toThrow(/signed by/);
    expect(() => assertSigner(signer(RELEASE_CERT_SHA256) + signer("0".repeat(64)))).toThrow(/signed by/);
    expect(() => assertSigner("Verifies\n")).toThrow(/no signer/);
  });

  it("checks the sidecar against the file", async () => {
    const apk = join(dir, "app.apk");
    writeFileSync(apk, "apk");
    await expect(assertSidecar(apk)).rejects.toThrow(/not found/);
    writeFileSync(`${apk}.sha256`, sidecarLine(await sha256File(apk), apk));
    await assertSidecar(apk);
    writeFileSync(apk, "other");
    await expect(assertSidecar(apk)).rejects.toThrow(/does not match/);
  });
});
