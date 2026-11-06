import { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin";
import { AuthInfo, Fee, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { BinaryWriter } from "cosmjs-types/binary";
import { describe, expect, it } from "vitest";
import { isFaithfulSignDoc } from "./canonical";
import { stakingMsgForChain } from "./msgEpoching";
import { msg, registry } from "./tx";

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const field = (n: number, value: Uint8Array) => new BinaryWriter().uint32((n << 3) | 2).bytes(value).finish();
const coin = (denom: string, amount: string) => Coin.encode({ denom, amount }).finish();

const delegate = msg.delegate("a", "v", "uhuahua", 5n);
const bodyWith = (...messages: { typeUrl: string; value: Uint8Array }[]) => TxBody.encode(TxBody.fromPartial({ messages })).finish();
const anyOf = (m: Parameters<typeof registry.encode>[0]) => ({ typeUrl: m.typeUrl, value: registry.encode(m) });
const auth = AuthInfo.encode(AuthInfo.fromPartial({ fee: Fee.fromPartial({ amount: [{ denom: "uhuahua", amount: "5000" }], gasLimit: 100000n }) })).finish();

describe("isFaithfulSignDoc", () => {
  it("accepts documents built by the wallet's own encoders, on any chain", () => {
    for (const m of [delegate, msg.send("a", "b", "uhuahua", 7n), stakingMsgForChain("bbn-1", delegate)]) {
      expect(isFaithfulSignDoc(bodyWith(anyOf(m)), auth)).toBe(true);
    }
  });

  it("accepts an explicit empty memo and repeated messages, which real transactions contain", () => {
    const body = bodyWith(anyOf(delegate), anyOf(delegate));
    expect(isFaithfulSignDoc(concat(body, new Uint8Array([0x12, 0x00])), auth)).toBe(true);
  });

  it("rejects a repeated coin in a message, where the chain would merge the hidden amount", () => {
    const value = concat(
      new BinaryWriter().uint32(10).string("a").uint32(18).string("v").finish(),
      field(3, coin("uhuahua", "1000000000000")),
      field(3, coin("uhuahua", "")),
    );
    expect(isFaithfulSignDoc(bodyWith({ typeUrl: delegate.typeUrl, value }), auth)).toBe(false);
  });

  it("rejects a repeated fee in AuthInfo", () => {
    const hidden = Fee.encode(Fee.fromPartial({ amount: [{ denom: "aaaa", amount: "1000000000000" }] })).finish();
    const shown = Fee.encode(Fee.fromPartial({ amount: [{ denom: "uhuahua", amount: "5000" }] })).finish();
    expect(isFaithfulSignDoc(bodyWith(anyOf(delegate)), concat(field(2, hidden), field(2, shown)))).toBe(false);
  });

  it("rejects a repeated message inside the Babylon wrapper", () => {
    const inner = registry.encode(delegate);
    const value = concat(field(1, inner), field(1, new Uint8Array()));
    expect(isFaithfulSignDoc(bodyWith({ typeUrl: "/babylon.epoching.v1.MsgWrappedDelegate", value }), auth)).toBe(false);
  });

  it("rejects a value in a field the wallet doesn't know, which it could never show", () => {
    const value = concat(registry.encode(delegate), field(9, new TextEncoder().encode("hidden")));
    expect(isFaithfulSignDoc(bodyWith({ typeUrl: delegate.typeUrl, value }), auth)).toBe(false);
  });

  it("rejects a memo that isn't valid text, which would show differently from what is signed", () => {
    for (const memo of [[0xc0, 0x0a, 0x00], [0x61, 0xed, 0xa0, 0x80]]) {
      expect(isFaithfulSignDoc(concat(bodyWith(anyOf(delegate)), field(2, new Uint8Array(memo))), auth)).toBe(false);
    }
    expect(isFaithfulSignDoc(concat(bodyWith(anyOf(delegate)), field(2, new TextEncoder().encode("hello ✓"))), auth)).toBe(true);
  });

  it("rejects malformed bytes instead of throwing", () => {
    expect(isFaithfulSignDoc(new Uint8Array([0x0a, 0xff]), auth)).toBe(false);
  });

  it("leaves unregistered message types to the unknown warning", () => {
    expect(isFaithfulSignDoc(bodyWith({ typeUrl: "/other.v1.Msg", value: new Uint8Array([1, 2, 3]) }), auth)).toBe(true);
  });
});
