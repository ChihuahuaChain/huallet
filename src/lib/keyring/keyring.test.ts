import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_CHAINS } from "../chains/builtin";
import { WrongPasswordError } from "../crypto/vault";
import { memoryKV, type KV } from "../kv";
import { generateMnemonic, isValidMnemonic, isValidPrivateKey, Keyring, KeyringLockedError, parseHdField, previewAddress, UnlockThrottledError } from "./keyring";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const chihuahua = BUILTIN_CHAINS.find((c) => c.chainId === "chihuahua-1")!;
const hub = BUILTIN_CHAINS.find((c) => c.chainId === "cosmoshub-4")!;

describe("keyring", () => {
  let local: KV;
  let session: KV;
  let keyring: Keyring;

  beforeEach(() => {
    local = memoryKV();
    session = memoryKV();
    keyring = new Keyring(local, session);
  });

  it("derives the standard Cosmos test vector on every 118 chain", async () => {
    const k = await keyring.create("password-123", { name: "Test", type: "mnemonic", secret: ABANDON });
    expect(await keyring.getAddress(k.id, hub)).toBe("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4");
    expect(await keyring.getAddress(k.id, chihuahua)).toMatch(/^chihuahua1/);
    const amino = await keyring.getAminoSigner(k.id, hub);
    expect((await amino.getAccounts())[0].address).toBe("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4");
  });

  it("signs amino and direct with the same key on chains with Ethereum-style keys", async () => {
    const evm = { ...hub, chainId: "evm-1", bip44: { coinType: 60 }, features: ["eth-address-gen", "eth-key-sign"] };
    const phrase = await keyring.create("password-123", { name: "Phrase", type: "mnemonic", secret: ABANDON });
    const raw = await keyring.addKey({ name: "Raw", type: "privateKey", secret: "11".repeat(32) });
    for (const { id } of [phrase, raw]) {
      const amino = await keyring.getAminoSigner(id, evm);
      expect(await amino.getAccounts()).toEqual([await keyring.getAccount(id, evm)]);
    }
    // The same chain described without those keys is another account, in the same session too.
    const plain = { ...evm, features: [] };
    expect((await keyring.getAccount(phrase.id, plain)).algo).toBe("secp256k1");
    expect(await (await keyring.getAminoSigner(phrase.id, plain)).getAccounts()).toEqual([await keyring.getAccount(phrase.id, plain)]);
  });

  it("never stores secrets in plaintext at rest", async () => {
    await keyring.create("password-123", { name: "Test", type: "mnemonic", secret: ABANDON });
    expect(JSON.stringify(await local.get("vault"))).not.toContain("abandon");
    expect(JSON.stringify(await keyring.listKeys())).not.toContain("abandon");
  });

  it("survives a service-worker restart while unlocked, and locks for good", async () => {
    await keyring.create("password-123", { name: "Test", type: "mnemonic", secret: ABANDON });
    const restarted = new Keyring(local, session);
    expect(await restarted.isUnlocked()).toBe(true);
    expect((await restarted.listKeys())[0].name).toBe("Test");
    await restarted.lock();
    expect(await new Keyring(local, session).isUnlocked()).toBe(false);
    await expect(restarted.addKey({ name: "x", type: "mnemonic", secret: ABANDON })).rejects.toBeInstanceOf(KeyringLockedError);
  });

  it("locks, unlocks, and rejects bad passwords", async () => {
    await keyring.create("password-123", { name: "Test", type: "mnemonic", secret: ABANDON });
    await keyring.lock();
    expect((await keyring.status()).unlocked).toBe(false);
    await expect(keyring.unlock("nope")).rejects.toBeInstanceOf(WrongPasswordError);
    await keyring.unlock("password-123");
    expect(await keyring.listKeys()).toHaveLength(1);
  });

  it("requires the password for sensitive actions", async () => {
    const k = await keyring.create("password-123", { name: "Test", type: "mnemonic", secret: ABANDON });
    await expect(keyring.revealSecret(k.id, "wrong")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await keyring.revealSecret(k.id, "password-123")).toBe(ABANDON);
  });

  it("adds accounts, rejects duplicates, changes password", async () => {
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    await keyring.addKey({ name: "B", type: "mnemonic", secret: ABANDON, hdIndex: 1 });
    await expect(keyring.addKey({ name: "C", type: "mnemonic", secret: ABANDON })).rejects.toThrow(/already imported/);
    await keyring.changePassword("password-123", "new-password-456");
    await keyring.lock();
    await keyring.unlock("new-password-456");
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["A", "B"]);
  });

  it("validates secrets", () => {
    expect(isValidMnemonic(generateMnemonic(24))).toBe(true);
    expect(isValidMnemonic(generateMnemonic(12))).toBe(true);
    expect(isValidMnemonic(ABANDON.replace("about", "abandon"))).toBe(false);
    expect(isValidPrivateKey("0x" + "11".repeat(32))).toBe(true);
    expect(isValidPrivateKey("00".repeat(32))).toBe(false);
  });
});

describe("ledger accounts", () => {
  it("derive addresses from the stored public key, never sign locally", async () => {
    const { Secp256k1HdWallet } = await import("@cosmjs/amino");
    const { fromBech32, toBech32, toHex } = await import("@cosmjs/encoding");
    const probe = await Secp256k1HdWallet.fromMnemonic(ABANDON);
    const pubkey = toHex((await probe.getAccounts())[0].pubkey);

    const keyring = new Keyring(memoryKV(), memoryKV());
    const k = await keyring.create("password-123", { name: "Nano", type: "ledger", secret: pubkey });
    expect(k.backedUp).toBe(true);
    expect(await keyring.getAddress(k.id, hub)).toBe("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4");
    expect(await keyring.getAddress(k.id, chihuahua)).toBe("chihuahua19rl4cm2hmr8afy4kldpxz3fka4jguq0al4qn7h");
    await expect(keyring.getDirectSigner(k.id, hub)).rejects.toThrow(/Ledger/);
    await expect(keyring.getAminoSigner(k.id, hub)).rejects.toThrow(/Ledger/);
    await expect(keyring.revealSecret(k.id, "password-123")).rejects.toThrow(/no secret/);
    const provenance = { ...hub, chainId: "pio-mainnet-1", bip44: { coinType: 505 }, bech32Config: { ...hub.bech32Config, bech32PrefixAccAddr: "pb" } };
    expect(await keyring.getAddress(k.id, provenance)).toBe(toBech32("pb", fromBech32("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4").data));
    const evm = { ...hub, chainId: "evm-1", bip44: { coinType: 60 }, features: ["eth-address-gen", "eth-key-sign"] };
    await expect(keyring.getAccount(k.id, evm)).rejects.toThrow(/does not support/);
    await expect(keyring.addKey({ name: "bad", type: "ledger", secret: "04" + "ab".repeat(32) })).rejects.toThrow(/Invalid Ledger/);
  });
});

describe("keyring concurrency", () => {
  /** A session store whose reads and removals wait until released. */
  function gatedSession(inner: KV) {
    let release = () => {};
    let gate: Promise<void> | null = null;
    const pause = () => {
      gate = new Promise((r) => (release = () => { gate = null; r(); }));
    };
    const kv: KV = {
      get: async (k) => {
        const v = await inner.get(k);
        await gate;
        return v as never;
      },
      set: (k, v) => inner.set(k, v),
      remove: async (k) => {
        await gate;
        await inner.remove(k);
      },
    };
    return { kv, pause, release: () => release() };
  }

  it("a load in flight during lock does not restore the session", async () => {
    const local = memoryKV();
    const inner = memoryKV();
    await new Keyring(local, inner).create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const session = gatedSession(inner);
    const cold = new Keyring(local, session.kv);
    session.pause();
    const inFlight = cold.isUnlocked();
    const locking = cold.lock();
    session.release();
    await Promise.all([inFlight, locking]);
    expect(await inner.get("session")).toBeUndefined();
    expect(await cold.isUnlocked()).toBe(false);
    expect(await inFlight).toBe(false);
  });

  it("a load started while the lock is removing the session stays locked", async () => {
    const local = memoryKV();
    const inner = memoryKV();
    await new Keyring(local, inner).create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const session = gatedSession(inner);
    const cold = new Keyring(local, session.kv);
    session.pause();
    const locking = cold.lock();
    const during = cold.isUnlocked();
    session.release();
    await locking;
    expect(await during).toBe(false);
    expect(await cold.isUnlocked()).toBe(false);
  });

  it("concurrent cold loads do not drop a key added meanwhile", async () => {
    const local = memoryKV();
    const session = memoryKV();
    await new Keyring(local, session).create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const cold = new Keyring(local, session);
    const [, added] = await Promise.all([cold.listKeys(), cold.addKey({ name: "B", type: "mnemonic", secret: ABANDON, hdIndex: 1 }), cold.listKeys()]);
    expect((await cold.listKeys()).map((k) => k.id)).toContain(added.id);
    await cold.lock();
    await cold.unlock("password-123");
    expect((await cold.listKeys()).map((k) => k.name)).toEqual(["A", "B"]);
  });

  it("concurrent cold loads share one result", async () => {
    const local = memoryKV();
    const session = memoryKV();
    await new Keyring(local, session).create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    let reads = 0;
    const counted: KV = { ...session, get: (k) => (reads++, session.get(k)) };
    const cold = new Keyring(local, counted);
    await Promise.all([cold.isUnlocked(), cold.isUnlocked(), cold.status()]);
    expect(reads).toBe(1);
  });

  it("a session write in flight during lock does not put the session back", async () => {
    const local = memoryKV();
    const session = memoryKV();
    const keyring = new Keyring(local, session);
    const k = await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON, backedUp: false });
    const exportKey = crypto.subtle.exportKey.bind(crypto.subtle) as (format: "raw", key: CryptoKey) => Promise<ArrayBuffer>;
    const spy = vi.spyOn(crypto.subtle, "exportKey").mockImplementationOnce(async (format, key) => {
      await keyring.lock();
      return exportKey(format as "raw", key);
    });
    await keyring.markBackedUp(k.id);
    spy.mockRestore();
    expect(await session.get("session")).toBeUndefined();
    expect(await keyring.isUnlocked()).toBe(false);
  });
});

describe("importKeys", () => {
  it("leaves the wallet untouched when any key in the batch is invalid", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    await expect(
      keyring.importKeys([
        { name: "B", type: "mnemonic", secret: ABANDON, hdIndex: 1 },
        { name: "C", type: "mnemonic", secret: "not a phrase" },
      ]),
    ).rejects.toThrow(/Invalid recovery phrase/);
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["A"]);
  });

  it("skips existing accounts and repeats inside the batch", async () => {
    const keyring = new Keyring(memoryKV(), memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const r = await keyring.importKeys([
      { name: "dup", type: "mnemonic", secret: ABANDON },
      { name: "B", type: "mnemonic", secret: ABANDON, hdIndex: 1 },
      { name: "B again", type: "mnemonic", secret: ABANDON, hdIndex: 1 },
    ]);
    expect(r.added.map((k) => k.name)).toEqual(["B"]);
    expect(r.skipped).toBe(2);
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["A", "B"]);
  });

  it("does not list accounts it failed to store", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const set = local.set;
    local.set = () => Promise.reject(new Error("quota"));
    await expect(keyring.importKeys([{ name: "B", type: "mnemonic", secret: ABANDON, hdIndex: 1 }])).rejects.toThrow(/quota/);
    local.set = set;
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["A"]);
  });
});

describe("password throttle", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts parallel wrong unlocks one by one", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    await keyring.lock();
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => keyring.unlock("wrong")));
    const errors = results.map((r) => (r as PromiseRejectedResult).reason);
    expect(errors.filter((e) => e instanceof WrongPasswordError)).toHaveLength(3);
    expect(errors.filter((e) => e instanceof UnlockThrottledError)).toHaveLength(5);
    expect(await local.get("unlock-throttle")).toMatchObject({ failures: 3 });
  });

  it("shares the counter between unlock, verifyPassword and sensitive actions", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    const k = await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    expect(await keyring.verifyPassword("wrong")).toBe(false);
    await expect(keyring.revealSecret(k.id, "wrong")).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(keyring.exportKeys("wrong")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await local.get("unlock-throttle")).toMatchObject({ failures: 3 });
    await expect(keyring.verifyPassword("password-123")).rejects.toBeInstanceOf(UnlockThrottledError);
    await expect(keyring.revealSecret(k.id, "password-123")).rejects.toBeInstanceOf(UnlockThrottledError);
    await keyring.lock();
    await expect(keyring.unlock("password-123")).rejects.toBeInstanceOf(UnlockThrottledError);
  });

  it("does not get in the way of someone who mistypes", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    const k = await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    expect(await keyring.verifyPassword("typo")).toBe(false);
    expect(await keyring.verifyPassword("typo")).toBe(false);
    expect(await keyring.verifyPassword("password-123")).toBe(true);
    expect(await local.get("unlock-throttle")).toBeUndefined();
    expect(await keyring.revealSecret(k.id, "password-123")).toBe(ABANDON);
  });

  it("lets the right password through once the wait is over", async () => {
    const keyring = new Keyring(memoryKV(), memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    for (let i = 0; i < 3; i++) await keyring.verifyPassword("wrong");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3000);
    expect(await keyring.verifyPassword("password-123")).toBe(true);
  });

  it("a failed attempt does not outlive a reset", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const attempt = keyring.verifyPassword("wrong");
    await keyring.reset();
    await attempt;
    expect(await local.get("unlock-throttle")).toBeUndefined();
  });

  it("verifyPassword still reports false with no wallet", async () => {
    expect(await new Keyring(memoryKV(), memoryKV()).verifyPassword("x")).toBe(false);
  });
});

describe("pendingBackupSecret", () => {
  it("needs the password before returning the phrase", async () => {
    const keyring = new Keyring(memoryKV(), memoryKV());
    const k = await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON, backedUp: false });
    await expect(keyring.pendingBackupSecret(k.id, "wrong")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await keyring.pendingBackupSecret(k.id, "password-123")).toBe(ABANDON);
    await keyring.markBackedUp(k.id);
    await expect(keyring.pendingBackupSecret(k.id, "password-123")).rejects.toThrow(/Not available/);
  });
});

describe("private key validation", () => {
  const N = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";

  it("uses the secp256k1 range", () => {
    expect(isValidPrivateKey("00".repeat(32))).toBe(false);
    expect(isValidPrivateKey(N)).toBe(false);
    expect(isValidPrivateKey("ff".repeat(32))).toBe(false);
    expect(isValidPrivateKey(N.slice(0, -1) + "0")).toBe(true);
    expect(isValidPrivateKey("00".repeat(31) + "01")).toBe(true);
    expect(isValidPrivateKey("0x" + N.toUpperCase())).toBe(false);
    expect(isValidPrivateKey("11".repeat(31))).toBe(false);
  });

  it("is enforced when storing", async () => {
    await expect(new Keyring(memoryKV(), memoryKV()).create("password-123", { name: "A", type: "privateKey", secret: N })).rejects.toThrow(/Invalid private key/);
  });
});

describe("HD field parsing", () => {
  it("accepts plain digits up to 2^31-1", () => {
    expect(parseHdField("0")).toBe(0);
    expect(parseHdField("42")).toBe(42);
    expect(parseHdField("2147483647")).toBe(2147483647);
  });

  it.each(["", " ", "1e3", "0x10", "-1", "1.5", "+1", " 1", "2147483648", "9".repeat(400)])("rejects %j", (v) => {
    expect(parseHdField(v)).toBeNaN();
  });
});

describe("backup state while locked", () => {
  it("follows the accounts and survives a lock", async () => {
    const keyring = new Keyring(memoryKV(), memoryKV());
    const k = await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON, backedUp: false });
    expect((await keyring.status()).backupPending).toBe(true);
    await keyring.lock();
    expect(await keyring.status()).toMatchObject({ unlocked: false, keys: [], backupPending: true });
    await keyring.unlock("password-123");
    await keyring.markBackedUp(k.id);
    await keyring.lock();
    expect((await keyring.status()).backupPending).toBe(false);
  });

  it("is learned at unlock for wallets that predate it, and cleared by a reset", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON, backedUp: false });
    await keyring.lock();
    await local.remove("backup-pending");
    expect((await keyring.status()).backupPending).toBe(false);
    await keyring.unlock("password-123");
    await keyring.lock();
    expect((await keyring.status()).backupPending).toBe(true);
    await keyring.reset();
    expect((await keyring.status()).backupPending).toBe(false);
  });

  it("does not change the vault format", async () => {
    const local = memoryKV();
    const keyring = new Keyring(local, memoryKV());
    await keyring.create("password-123", { name: "A", type: "mnemonic", secret: ABANDON });
    const vault = await local.get<Record<string, unknown>>("vault");
    expect(Object.keys(vault!).sort()).toEqual(["cipher", "ciphertext", "kdf", "version"]);
  });
});

describe("previewAddress", () => {
  it("derives an address for each account type without a wallet", async () => {
    const { Secp256k1HdWallet } = await import("@cosmjs/amino");
    const { toHex } = await import("@cosmjs/encoding");
    const pubkey = toHex((await (await Secp256k1HdWallet.fromMnemonic(ABANDON)).getAccounts())[0].pubkey);
    const expected = "chihuahua19rl4cm2hmr8afy4kldpxz3fka4jguq0al4qn7h";
    expect(await previewAddress({ type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 0 })).toBe(expected);
    expect(await previewAddress({ type: "ledger", secret: pubkey, hdAccount: 0, hdIndex: 0 })).toBe(expected);
    expect(await previewAddress({ type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 1 })).not.toBe(expected);
    expect(await previewAddress({ type: "privateKey", secret: "11".repeat(32), hdAccount: 0, hdIndex: 0 })).toMatch(/^chihuahua1/);
  });

  it("matches the address the keyring uses once stored", async () => {
    const keyring = new Keyring(memoryKV(), memoryKV());
    const secret = "11".repeat(32);
    const k = await keyring.create("password-123", { name: "A", type: "privateKey", secret });
    expect(await previewAddress({ type: "privateKey", secret, hdAccount: 0, hdIndex: 0 })).toBe(await keyring.getAddress(k.id, chihuahua));
  });
});
