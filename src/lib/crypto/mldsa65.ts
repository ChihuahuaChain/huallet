// ML-DSA-65 (FIPS 204) account keys, as Cosmos SDK 0.55 defines them.
//
// The key is derived from the same recovery phrase and BIP-44 path as a secp256k1 account: the
// 32-byte BIP-32 private key at that path is the ML-DSA key generation seed. The address is the
// first 20 bytes of SHA-256 over the 1952-byte public key, so it differs from the secp256k1
// address of the same phrase. Signatures are deterministic, with an empty context, over the raw
// sign bytes.

import { Bip39, EnglishMnemonic, sha256, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { toBase64, toBech32 } from "@cosmjs/encoding";
import { makeSignBytes, type AccountData, type DirectSignResponse, type OfflineDirectSigner } from "@cosmjs/proto-signing";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { BinaryWriter } from "cosmjs-types/binary";
import type { Any } from "cosmjs-types/google/protobuf/any";
import type { SignDoc } from "cosmjs-types/cosmos/tx/v1beta1/tx";

export const ML_DSA_65_ALGO = "ml_dsa_65";
export const ML_DSA_65_PUBKEY_TYPE_URL = "/cosmos.crypto.mldsa65.PubKey";
export const ML_DSA_65_AMINO_PUBKEY_TYPE = "cometbft/PubKeyMlDsa65";
export const ML_DSA_65_PUBKEY_SIZE = 1952;
export const ML_DSA_65_SIGNATURE_SIZE = 3309;

export interface MlDsa65Keypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export function mlDsa65KeypairFromSeed(seed: Uint8Array): MlDsa65Keypair {
  if (seed.length !== 32) throw new Error("ML-DSA-65 needs a 32-byte seed");
  return ml_dsa65.keygen(seed);
}

export async function mlDsa65KeypairFromMnemonic(mnemonic: string, hdPath: string): Promise<MlDsa65Keypair> {
  const master = await Bip39.mnemonicToSeed(new EnglishMnemonic(mnemonic));
  const { privkey } = Slip10.derivePath(Slip10Curve.Secp256k1, master, stringToPath(hdPath));
  try {
    return mlDsa65KeypairFromSeed(privkey);
  } finally {
    privkey.fill(0);
  }
}

export function mlDsa65RawAddress(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== ML_DSA_65_PUBKEY_SIZE) throw new Error("Invalid ML-DSA-65 public key");
  return sha256(publicKey).slice(0, 20);
}

export function mlDsa65Sign(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  return ml_dsa65.sign(message, secretKey, { extraEntropy: false });
}

export function mlDsa65Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  return signature.length === ML_DSA_65_SIGNATURE_SIZE && ml_dsa65.verify(signature, message, publicKey);
}

/** The key as it goes into a transaction's signer info. */
export function mlDsa65PubkeyAny(publicKey: Uint8Array): Any {
  if (publicKey.length !== ML_DSA_65_PUBKEY_SIZE) throw new Error("Invalid ML-DSA-65 public key");
  return { typeUrl: ML_DSA_65_PUBKEY_TYPE_URL, value: BinaryWriter.create().uint32(10).bytes(publicKey).finish() };
}

export function isMlDsa65Account(account: Pick<AccountData, "algo">): boolean {
  return (account.algo as string) === ML_DSA_65_ALGO;
}

/** Signs SIGN_MODE_DIRECT documents with one ML-DSA-65 key. */
export class DirectMlDsa65Wallet implements OfflineDirectSigner {
  private readonly address: string;

  constructor(
    private readonly keypair: MlDsa65Keypair,
    prefix: string,
  ) {
    this.address = toBech32(prefix, mlDsa65RawAddress(keypair.publicKey));
  }

  static async fromMnemonic(mnemonic: string, options: { prefix: string; hdPath: string }): Promise<DirectMlDsa65Wallet> {
    return new DirectMlDsa65Wallet(await mlDsa65KeypairFromMnemonic(mnemonic, options.hdPath), options.prefix);
  }

  async getAccounts(): Promise<readonly AccountData[]> {
    return [{ address: this.address, algo: ML_DSA_65_ALGO as AccountData["algo"], pubkey: this.keypair.publicKey }];
  }

  async signDirect(signerAddress: string, signDoc: SignDoc): Promise<DirectSignResponse> {
    if (signerAddress !== this.address) throw new Error(`Address ${signerAddress} not found in wallet`);
    const signature = mlDsa65Sign(this.keypair.secretKey, makeSignBytes(signDoc));
    return {
      signed: signDoc,
      signature: { pub_key: { type: ML_DSA_65_AMINO_PUBKEY_TYPE, value: toBase64(this.keypair.publicKey) }, signature: toBase64(signature) },
    };
  }
}
