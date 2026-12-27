// Amino JSON signing with Ethereum-style keys (Injective, Dymension, XPLA, …). The sign bytes are
// those of any Cosmos chain, but hashed with keccak256 instead of sha256, and the address is the
// Ethereum one. cosmjs has such a wallet for direct signing only.

import { encodeEthSecp256k1Signature, rawEthSecp256k1PubkeyToRawAddress, serializeSignDoc, type AminoSignResponse, type OfflineAminoSigner, type StdSignDoc } from "@cosmjs/amino";
import { Bip39, EnglishMnemonic, keccak256, Secp256k1, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { toBech32 } from "@cosmjs/encoding";
import type { AccountData } from "@cosmjs/proto-signing";

export function ethAminoDigest(signDoc: StdSignDoc): Uint8Array {
  return keccak256(serializeSignDoc(signDoc));
}

/** Signs amino documents with one Ethereum-style secp256k1 key. */
export class AminoEthSecp256k1Wallet implements OfflineAminoSigner {
  private readonly pubkey: Uint8Array;
  private readonly address: string;

  constructor(
    private readonly privkey: Uint8Array,
    prefix: string,
  ) {
    this.pubkey = Secp256k1.compressPubkey(Secp256k1.makeKeypair(privkey).pubkey);
    this.address = toBech32(prefix, rawEthSecp256k1PubkeyToRawAddress(this.pubkey));
  }

  static async fromMnemonic(mnemonic: string, options: { prefix: string; hdPath: string }): Promise<AminoEthSecp256k1Wallet> {
    const master = await Bip39.mnemonicToSeed(new EnglishMnemonic(mnemonic));
    const { privkey } = Slip10.derivePath(Slip10Curve.Secp256k1, master, stringToPath(options.hdPath));
    return new AminoEthSecp256k1Wallet(privkey, options.prefix);
  }

  async getAccounts(): Promise<readonly AccountData[]> {
    return [{ address: this.address, algo: "eth_secp256k1", pubkey: this.pubkey }];
  }

  async signAmino(signerAddress: string, signDoc: StdSignDoc): Promise<AminoSignResponse> {
    if (signerAddress !== this.address) throw new Error(`Address ${signerAddress} not found in wallet`);
    const signature = Secp256k1.createSignature(ethAminoDigest(signDoc), this.privkey);
    return { signed: signDoc, signature: encodeEthSecp256k1Signature(this.pubkey, new Uint8Array([...signature.r(32), ...signature.s(32)])) };
  }
}
