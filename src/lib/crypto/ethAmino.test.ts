import type { StdSignDoc } from "@cosmjs/amino";
import { Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { fromBase64, fromHex } from "@cosmjs/encoding";
import { serializeSignDoc } from "@cosmjs/amino";
import { describe, expect, it } from "vitest";
import { AminoEthSecp256k1Wallet, ethAminoDigest } from "./ethAmino";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const transfer = (channel: string, token: { denom: string; amount: string }, sender: string, receiver: string, revision_height: string) => ({
  type: "cosmos-sdk/MsgTransfer",
  value: { source_port: "transfer", source_channel: channel, token, sender, receiver, timeout_height: { revision_number: "1", revision_height } },
});

/** SIGN_MODE_LEGACY_AMINO_JSON transactions these chains accepted; account numbers come from the signers' accounts. */
const ON_CHAIN: Array<{ hash: string; pubkeyType: string; pubkey: string; signature: string; doc: StdSignDoc & { timeout_height?: string } }> = [
  {
    hash: "AD74F3D7C5DF0381128B708CBAC369F975176995AF0F48AED6507B45DE1D77EF",
    pubkeyType: "/injective.crypto.v1beta1.ethsecp256k1.PubKey",
    pubkey: "As0uV7lNh8abXFlJDKlIuhH2culKcGetX2ODlTUQm4e1",
    signature: "451L060bVZKSgCFLWe/2do/Sn/v5j5rzahy7SlvyOXEb3TP/dLMKIb+oQuzzJl5A2UEF0d89tgUrsdLZ4ljswg==",
    doc: {
      chain_id: "injective-1",
      account_number: "171960",
      sequence: "61",
      fee: { amount: [{ denom: "inj", amount: "265765500000000" }], gas: "177177" },
      msgs: [transfer("channel-8", { denom: "inj", amount: "2211211720317970840" }, "inj1g079w84pfywvjprx84sd6ekgrf78q8hxlchrp5", "osmo1hsf4aw3m8ggzuz9gkc9ekua2ck40ljc8fmw0xw", "79202781")],
      memo: "OsmosisFE",
      timeout_height: "197774648",
    },
  },
  {
    hash: "7D19C38DADDA9F17A048CE6193C97B31A37AD53E4806E5FC970C4EFCCBAA1385",
    pubkeyType: "/ethermint.crypto.v1.ethsecp256k1.PubKey",
    pubkey: "Ai7QXIxJl2zkKnfvb939U2tE+xxE8c1wP4RmkufzCWxi",
    signature: "qrShBK7Ko6Y4IP1XajyvU9Chss8PcmK8thSp4QQbIsBQgIVd7wlFJlsD8aR/xAc/7Z0hLU4Z+6Jwpf0j0SCjSQ==",
    doc: {
      chain_id: "dymension_1100-1",
      account_number: "1056914",
      sequence: "181",
      fee: { amount: [{ denom: "adym", amount: "5112800000000000" }], gas: "255640" },
      msgs: [
        transfer(
          "channel-5",
          { denom: "ibc/E3AB0DFDE9E782262B770C32DF94AC2A92B93DC4825376D6F6C874D3C877864E", amount: "88513381325881" },
          "dym1df6h8tzmkwmtq4x48a7gywmhcqjp48xrkkf009",
          "axelar15pawnarwrhp6zmcc36h38jgaww723q8kylslhf",
          "39838377",
        ),
      ],
      memo: "",
    },
  },
  {
    hash: "A2E77E91F8D78B3594DC922AD6B899FB369390D1756EA6DF444527452AE1077C",
    pubkeyType: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey",
    pubkey: "Azg5QSN/iiF2BsAgWixAtDY5XDO3ZQ/o3UL7ltQ5QPMt",
    signature: "IdUKgi/jz/SrolWaxKiJAaP8ZxMw95Wctqgo/DwQDb5tsy9kGzAyf3bH7oMmPuoUzR5hgvhZPjrHXFEtRnmxaA==",
    doc: {
      chain_id: "dimension_37-1",
      account_number: "61956",
      sequence: "178",
      fee: { amount: [{ denom: "axpla", amount: "1655050000000000000" }], gas: "165505" },
      msgs: [transfer("channel-9", { denom: "axpla", amount: "75000000000000000000" }, "xpla19ul9dntect4vc39jxv8cj3rhhw7v75tcxmmqdt", "osmo1ny28vd2cmwssj6xmkp8gf0njppx7stpx7rjx4s", "79134005")],
      memo: "",
    },
  },
];

describe("ethAminoDigest", () => {
  it.each(ON_CHAIN)("is what the signer of $doc.chain_id transaction $hash signed", async ({ doc, pubkey, signature }) => {
    const sig = Secp256k1Signature.fromFixedLength(fromBase64(signature));
    expect(await Secp256k1.verifySignature(sig, ethAminoDigest(doc), fromBase64(pubkey))).toBe(true);
    expect(await Secp256k1.verifySignature(sig, sha256(serializeSignDoc(doc)), fromBase64(pubkey))).toBe(false);
  });
});

describe("AminoEthSecp256k1Wallet", () => {
  const ADDRESS = "inj1npvwllfr9dqr8erajqqr6s0vxnk2ak55re90dz";
  const doc: StdSignDoc = {
    chain_id: "injective-1",
    account_number: "1",
    sequence: "0",
    fee: { amount: [{ denom: "inj", amount: "1" }], gas: "200000" },
    msgs: [{ type: "cosmos-sdk/MsgSend", value: { from_address: ADDRESS, to_address: ADDRESS, amount: [{ denom: "inj", amount: "1" }] } }],
    memo: "huallet",
  };
  // Computed with a separate RFC 6979 and keccak256 implementation.
  const PUBKEY = "Ajewu3qCiNOO1JpSS13JjP8+tcqCTJ+dwN/bPZzWAPKZ";
  const SIGNATURE = "opprtAdfp/ysBDV6s0y2I+61uzYXurqfi3AaOn+odVdMbUk18sOtJZNZdLFlhESBZ2TsenVsrc2O5D1vEWzmtw==";

  it("derives the Ethereum address of a phrase and makes the expected signature", async () => {
    const w = await AminoEthSecp256k1Wallet.fromMnemonic(ABANDON, { prefix: "inj", hdPath: "m/44'/60'/0'/0/0" });
    expect(await w.getAccounts()).toEqual([{ address: ADDRESS, algo: "eth_secp256k1", pubkey: fromBase64(PUBKEY) }]);
    expect(await w.signAmino(ADDRESS, doc)).toEqual({ signed: doc, signature: { pub_key: { type: "os/PubKeyEthSecp256k1", value: PUBKEY }, signature: SIGNATURE } });
  });

  it("signs the same with the private key of that path, and for no other address", async () => {
    const w = new AminoEthSecp256k1Wallet(fromHex("1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727"), "inj");
    expect((await w.signAmino(ADDRESS, doc)).signature.signature).toBe(SIGNATURE);
    await expect(w.signAmino("inj1someoneelse", doc)).rejects.toThrow("not found");
  });
});
