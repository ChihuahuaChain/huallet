import { sha256 } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import { makeSignBytes } from "@cosmjs/proto-signing";
import { describe, expect, it } from "vitest";
import {
  DirectMlDsa65Wallet,
  ML_DSA_65_PUBKEY_SIZE,
  ML_DSA_65_SIGNATURE_SIZE,
  mlDsa65KeypairFromMnemonic,
  mlDsa65KeypairFromSeed,
  mlDsa65PubkeyAny,
  mlDsa65Sign,
  mlDsa65Verify,
} from "./mldsa65";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// Reference values from `simd keys add --recover --key-type ml_dsa_65` (Cosmos SDK v0.55.2).
const SIMD = [
  { path: "m/44'/118'/0'/0/0", address: "cosmos1lvscj0p3939wz8es7z3n9n566ugpcan7yqkyyl", pubkeySha256: "fb21893c312c4ae11f30f0a332ce9ad7101c767ecf3bdae4d0c339b620292b0c" },
  { path: "m/44'/118'/0'/0/1", address: "cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5", pubkeySha256: "d2871997a2c605653ab6072534ca0e6a411780cb4d238f25bdfaf8368366ab6c" },
];

describe("ML-DSA-65 accounts", () => {
  it.each(SIMD)("derives the Cosmos SDK key and address at $path", async ({ path, address, pubkeySha256 }) => {
    const wallet = await DirectMlDsa65Wallet.fromMnemonic(ABANDON, { prefix: "cosmos", hdPath: path });
    const [account] = await wallet.getAccounts();
    expect(account.algo).toBe("ml_dsa_65");
    expect(account.pubkey).toHaveLength(ML_DSA_65_PUBKEY_SIZE);
    expect(toHex(sha256(account.pubkey))).toBe(pubkeySha256);
    expect(account.address).toBe(address);
  });

  it("uses the chain's own address prefix", async () => {
    const wallet = await DirectMlDsa65Wallet.fromMnemonic(ABANDON, { prefix: "chihuahua", hdPath: SIMD[0].path });
    expect((await wallet.getAccounts())[0].address).toMatch(/^chihuahua1[0-9a-z]{38}$/);
  });

  it("signs deterministically and only verifies the signed message", async () => {
    const { publicKey, secretKey } = await mlDsa65KeypairFromMnemonic(ABANDON, SIMD[0].path);
    const message = new TextEncoder().encode("huallet");
    const signature = mlDsa65Sign(secretKey, message);
    expect(signature).toHaveLength(ML_DSA_65_SIGNATURE_SIZE);
    expect(toHex(mlDsa65Sign(secretKey, message))).toBe(toHex(signature));
    expect(mlDsa65Verify(publicKey, message, signature)).toBe(true);
    expect(mlDsa65Verify(publicKey, new TextEncoder().encode("huallet!"), signature)).toBe(false);
    expect(mlDsa65Verify(publicKey, message, signature.slice(1))).toBe(false);
  });

  it("signs the direct sign bytes and refuses another signer", async () => {
    const wallet = await DirectMlDsa65Wallet.fromMnemonic(ABANDON, { prefix: "cosmos", hdPath: SIMD[0].path });
    const [account] = await wallet.getAccounts();
    const doc = { bodyBytes: new Uint8Array([1, 2]), authInfoBytes: new Uint8Array([3]), chainId: "pqtest-1", accountNumber: 7n };
    const { signature } = await wallet.signDirect(account.address, doc);
    expect(signature.pub_key.type).toBe("cometbft/PubKeyMlDsa65");
    expect(mlDsa65Verify(account.pubkey, makeSignBytes(doc), Uint8Array.from(atob(signature.signature), (c) => c.charCodeAt(0)))).toBe(true);
    await expect(wallet.signDirect(SIMD[1].address, doc)).rejects.toThrow(/not found/);
  });

  it("encodes the public key as a cosmos.crypto.mldsa65.PubKey", async () => {
    const { publicKey } = mlDsa65KeypairFromSeed(new Uint8Array(32));
    const any = mlDsa65PubkeyAny(publicKey);
    expect(any.typeUrl).toBe("/cosmos.crypto.mldsa65.PubKey");
    // field 1, length-delimited, 1952 bytes (varint a0 0f)
    expect(toHex(any.value.slice(0, 3))).toBe("0aa00f");
    expect(any.value).toHaveLength(3 + ML_DSA_65_PUBKEY_SIZE);
    expect(() => mlDsa65PubkeyAny(new Uint8Array(33))).toThrow();
  });

  it("rejects a seed of the wrong size", () => {
    expect(() => mlDsa65KeypairFromSeed(new Uint8Array(31))).toThrow();
  });
});
