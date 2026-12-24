import { Bip39, EnglishMnemonic, Secp256k1, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_CHAINS } from "../chains/builtin";
import type { ChainInfo } from "../chains/types";
import { decrypt, encryptWithKey, type EncryptedVault } from "../crypto/vault";
import { memoryKV, type KV } from "../kv";
import { createTransfer, FrameCollector, open, toNewKeys } from "../sync/transfer";
import { hdPathFor, Keyring, keySupportsChain, ML_DSA_65_FEATURE, PostQuantumKeyError, previewAddress, type NewKey } from "./keyring";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const hub = BUILTIN_CHAINS.find((c) => c.chainId === "cosmoshub-4")!;
const pqHub: ChainInfo = { ...hub, features: [...(hub.features ?? []), ML_DSA_65_FEATURE] };
const pqEvm: ChainInfo = { ...pqHub, chainId: "evm-1", features: [ML_DSA_65_FEATURE, "eth-key-sign"] };
// simd v0.55.2: keys add --recover --key-type ml_dsa_65
const SIMD_ADDRESS = "cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl";

/** The classic key of the phrase, as another wallet exports it or a Ledger shows it. */
async function classicKey(index = 0, coinType = 118) {
  const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(ABANDON));
  const { privkey } = Slip10.derivePath(Slip10Curve.Secp256k1, seed, stringToPath(hdPathFor(coinType, 0, index)));
  return { privkey: toHex(privkey), pubkey: toHex(Secp256k1.compressPubkey(Secp256k1.makeKeypair(privkey).pubkey)) };
}

describe("post-quantum accounts in the keyring", () => {
  let keyring: Keyring;
  beforeEach(() => {
    keyring = new Keyring(memoryKV(), memoryKV());
  });

  it("derives the Cosmos SDK address on a chain that accepts ML-DSA-65", async () => {
    const k = await keyring.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    expect(k.algo).toBe("ml_dsa_65");
    expect(await keyring.getAddress(k.id, pqHub)).toBe(SIMD_ADDRESS);
    const account = await keyring.getAccount(k.id, pqHub);
    expect(account.algo).toBe("ml_dsa_65");
    expect(account.pubkey).toHaveLength(1952);
    expect(await previewAddress({ type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 0, algo: "ml_dsa_65" }, "cosmos")).toBe(SIMD_ADDRESS);
  });

  it("never derives an address where the chain could not spend from it", async () => {
    const k = await keyring.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    await expect(keyring.getAddress(k.id, hub)).rejects.toBeInstanceOf(PostQuantumKeyError);
    await expect(keyring.getAccount(k.id, pqEvm)).rejects.toBeInstanceOf(PostQuantumKeyError);
    // A supporting chain seen first must not leak its address to another chain of the same coin type.
    expect(await keyring.getAddress(k.id, pqHub)).toBe(SIMD_ADDRESS);
    await expect(keyring.getAddress(k.id, hub)).rejects.toBeInstanceOf(PostQuantumKeyError);
    expect(keySupportsChain(k, pqHub)).toBe(true);
    expect(keySupportsChain(k, hub)).toBe(false);
    expect(keySupportsChain(k, pqEvm)).toBe(false);
  });

  it("signs direct only", async () => {
    const k = await keyring.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    await expect(keyring.getAminoSigner(k.id, pqHub)).rejects.toBeInstanceOf(PostQuantumKeyError);
    const signer = await keyring.getDirectSigner(k.id, pqHub);
    const { signature } = await signer.signDirect(SIMD_ADDRESS, { bodyBytes: new Uint8Array(), authInfoBytes: new Uint8Array(), chainId: "x", accountNumber: 0n });
    expect(signature.pub_key.type).toBe("cometbft/PubKeyMlDsa65");
  });

  it("refuses to back a classic and a post-quantum account with one phrase and path", async () => {
    await keyring.create("password-123", { name: "Classic", type: "mnemonic", secret: ABANDON });
    await expect(keyring.addKey({ name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" })).rejects.toThrow(/already used by the classic account "Classic"/);
    expect(await keyring.listKeys()).toHaveLength(1);

    // The other way round too: the classic account would expose the post-quantum key later.
    const other = new Keyring(memoryKV(), memoryKV());
    await other.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    await expect(other.addKey({ name: "Classic", type: "mnemonic", secret: ABANDON })).rejects.toThrow(/already used by the post-quantum account "PQ"/);
  });

  it("leaves out only the conflicting accounts of a transfer, and names them", async () => {
    const { privkey } = await classicKey(1);
    await keyring.create("password-123", { name: "Classic", type: "mnemonic", secret: ABANDON });
    const { code, frames } = await createTransfer([
      { name: "Quantum", type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 0, backedUp: true, algo: "ml_dsa_65" },
      { name: "Other quantum", type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 1, backedUp: true, algo: "ml_dsa_65" },
      { name: "Raw", type: "privateKey", secret: privkey, hdAccount: 0, hdIndex: 0, backedUp: true },
      { name: "Second", type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 2, backedUp: true },
      { name: "Same", type: "mnemonic", secret: ABANDON, hdAccount: 0, hdIndex: 0, backedUp: true },
    ]);
    const collector = new FrameCollector();
    for (const f of frames) collector.add(f);
    const { added, skipped, refused } = await keyring.importKeys(toNewKeys(await open(collector.envelope(), code)));
    expect(added.map((k) => k.name)).toEqual(["Other quantum", "Second"]);
    expect(skipped).toBe(1);
    expect(refused).toEqual(["Quantum", "Raw"]);
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["Classic", "Other quantum", "Second"]);
  });

  it("refuses the same key held as a private key or on a Ledger, in either order", async () => {
    const { privkey, pubkey } = await classicKey();
    const pq: NewKey = { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" };
    const bare: NewKey[] = [
      { name: "Raw", type: "privateKey", secret: `0x${privkey.toUpperCase()}` },
      { name: "Nano", type: "ledger", secret: pubkey },
    ];
    for (const classic of bare) {
      const first = new Keyring(memoryKV(), memoryKV());
      await first.create("password-123", pq);
      await expect(first.addKey(classic)).rejects.toThrow(/belongs to the recovery phrase and path of the post-quantum account "PQ"/);
      expect(await first.listKeys()).toHaveLength(1);

      const second = new Keyring(memoryKV(), memoryKV());
      await second.create("password-123", classic);
      await expect(second.addKey(pq)).rejects.toThrow(`already used by the classic account "${classic.name}"`);
      expect(await second.listKeys()).toHaveLength(1);
      // Another index has other keys.
      await expect(second.addKey({ ...pq, hdIndex: 1 })).resolves.toMatchObject({ algo: "ml_dsa_65" });
    }
  });

  it("compares keys at the coin type of every known chain", async () => {
    const { privkey } = await classicKey(0, 330);
    const raw: NewKey = { name: "Raw", type: "privateKey", secret: privkey };
    const known = new Keyring(memoryKV(), memoryKV(), async () => [118, 330]);
    await known.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    await expect(known.addKey(raw)).rejects.toBeInstanceOf(PostQuantumKeyError);
    // On no chain of this wallet is that key the seed of the post-quantum account.
    await keyring.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    await expect(keyring.addKey(raw)).resolves.toMatchObject({ name: "Raw" });
  });

  it("holds when both are added at the same moment", async () => {
    const { privkey } = await classicKey();
    await keyring.create("password-123", { name: "First", type: "privateKey", secret: "4f".repeat(32) });
    const results = await Promise.allSettled([
      keyring.addKey({ name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" }),
      keyring.addKey({ name: "Raw", type: "privateKey", secret: privkey }),
      keyring.addKey({ name: "Classic", type: "mnemonic", secret: ABANDON }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    expect((await keyring.listKeys()).map((k) => k.name)).toEqual(["First", "PQ"]);
  });

  it("does not add an account to a wallet locked during the check", async () => {
    let lockNow = false;
    const wallet: Keyring = new Keyring(memoryKV(), memoryKV(), async () => {
      if (lockNow) await wallet.lock();
      return [118, 2 ** 31];
    });
    await wallet.create("password-123", { name: "Raw", type: "privateKey", secret: "4f".repeat(32) });
    lockNow = true;
    await expect(wallet.addKey({ name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" })).rejects.toThrow(/locked/);
    lockNow = false;
    await wallet.unlock("password-123");
    expect((await wallet.listKeys()).map((k) => k.name)).toEqual(["Raw"]);
    await expect(wallet.addKey({ name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" })).resolves.toMatchObject({ name: "PQ" });
  });

  it("keeps a classic and a post-quantum account of one phrase apart on different paths", async () => {
    const classic = await keyring.create("password-123", { name: "Classic", type: "mnemonic", secret: ABANDON });
    const pq = await keyring.addKey({ name: "PQ", type: "mnemonic", secret: ABANDON, hdIndex: 1, algo: "ml_dsa_65" });
    expect(classic.algo).toBeUndefined();
    expect(await keyring.getAddress(classic.id, pqHub)).toBe("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4");
    expect(await keyring.getAddress(pq.id, pqHub)).toBe("cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5");
    await expect(keyring.addKey({ name: "Again", type: "mnemonic", secret: ABANDON, hdIndex: 1, algo: "ml_dsa_65" })).rejects.toThrow(/already imported/);
    const exported = await keyring.exportKeys("password-123");
    expect(exported.map((e) => e.algo)).toEqual([undefined, "ml_dsa_65"]);
    const other = new Keyring(memoryKV(), memoryKV());
    await other.create("password-456", exported[0]);
    expect((await other.importKeys(exported)).added.map((a) => a.algo)).toEqual(["ml_dsa_65"]);
  });

  it("survives a restart with its algorithm", async () => {
    const local = memoryKV();
    const first = new Keyring(local, memoryKV());
    await first.create("password-123", { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
    const second = new Keyring(local, memoryKV());
    await second.unlock("password-123");
    const [k] = await second.listKeys();
    expect(k.algo).toBe("ml_dsa_65");
    expect(await second.getAddress(k.id, pqHub)).toBe(SIMD_ADDRESS);
  });

  describe("in storage", () => {
    const PASSWORD = "password-123";
    const read = async (local: KV) => {
      const { plaintext, key } = await decrypt(PASSWORD, (await local.get<EncryptedVault>("vault"))!);
      return { keys: (JSON.parse(plaintext) as { keys: Record<string, unknown>[] }).keys, key };
    };

    it("keeps the phrase out of the field older versions derive from", async () => {
      const local = memoryKV();
      const session = memoryKV();
      const wallet = new Keyring(local, session);
      await wallet.create(PASSWORD, { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
      const classic = await wallet.addKey({ name: "Classic", type: "mnemonic", secret: ABANDON, hdIndex: 1 });
      const expected = [{ name: "PQ", secret: "", pqSecret: ABANDON, algo: "ml_dsa_65" }, { name: "Classic", secret: ABANDON }];
      expect((await read(local)).keys).toMatchObject(expected);
      expect((await read(local)).keys[1]).not.toHaveProperty("pqSecret");
      expect(((await session.get("session")) as { keys: unknown }).keys).toMatchObject(expected);

      // Another process reads the session, a restart reads the vault, a new password rewrites it.
      const resumed = new Keyring(local, session);
      const [pq] = await resumed.listKeys();
      expect(await resumed.revealSecret(pq.id, PASSWORD)).toBe(ABANDON);
      expect(await resumed.getAddress(pq.id, pqHub)).toBe(SIMD_ADDRESS);
      await resumed.changePassword(PASSWORD, "password-456");
      const restarted = new Keyring(local, memoryKV());
      await restarted.unlock("password-456");
      expect(await restarted.getAddress(pq.id, pqHub)).toBe(SIMD_ADDRESS);
      expect(await restarted.getAddress(classic.id, hub)).toMatch(/^cosmos1/);
      expect(Object.keys(pq)).not.toContain("pqSecret");
    });

    it("moves the phrase of a development vault when it is unlocked", async () => {
      const local = memoryKV();
      const wallet = new Keyring(local, memoryKV());
      const { id } = await wallet.create(PASSWORD, { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" });
      const vault = (await local.get<EncryptedVault>("vault"))!;
      const { keys, key } = await read(local);
      const { pqSecret, ...old } = keys[0];
      await local.set("vault", await encryptWithKey(key, vault.kdf, JSON.stringify({ keys: [{ ...old, secret: pqSecret }] })));

      const later = new Keyring(local, memoryKV());
      await later.unlock(PASSWORD);
      expect(await later.getAddress(id, pqHub)).toBe(SIMD_ADDRESS);
      expect((await read(local)).keys).toMatchObject([{ id, secret: "", pqSecret: ABANDON, algo: "ml_dsa_65" }]);

      const again = new Keyring(local, memoryKV());
      const set = vi.spyOn(local, "set");
      await again.unlock(PASSWORD);
      expect(set.mock.calls.map(([name]) => name)).not.toContain("vault");
      expect(await again.getAddress(id, pqHub)).toBe(SIMD_ADDRESS);
    });
  });

  it("needs a recovery phrase and a known algorithm", async () => {
    await expect(keyring.create("password-123", { name: "x", type: "privateKey", secret: "4f".repeat(32), algo: "ml_dsa_65" })).rejects.toBeInstanceOf(PostQuantumKeyError);
    await expect(keyring.create("password-123", { name: "x", type: "mnemonic", secret: ABANDON, algo: "falcon" as never })).rejects.toThrow(/Unknown key algorithm/);
  });
});
