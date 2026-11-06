import { makeSignDoc, serializeSignDoc } from "@cosmjs/amino";
import { Secp256k1, Secp256k1Signature, sha256 } from "@cosmjs/crypto";
import { fromBase64 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";
import { stakingMsgForChain, unwrapStakingMsg, usesEpochedStaking, WRAPPED_DELEGATE, WRAPPED_REDELEGATE, WRAPPED_UNDELEGATE } from "./msgEpoching";
import { aminoTypes, msg, registry, summarize } from "./tx";

const amount = { denom: "ubbn", amount: "1244099" };

describe("Babylon wrapped staking messages", () => {
  it("wraps staking messages only on epoched chains", () => {
    const m = msg.delegate("a", "v", "ubbn", 5n);
    expect(usesEpochedStaking("bbn-1")).toBe(true);
    expect(stakingMsgForChain("bbn-1", m)).toEqual({ typeUrl: WRAPPED_DELEGATE, value: { msg: m.value } });
    expect(stakingMsgForChain("chihuahua-1", m)).toBe(m);
    expect(stakingMsgForChain("bbn-1", msg.undelegate("a", "v", "ubbn", 5n)).typeUrl).toBe(WRAPPED_UNDELEGATE);
    expect(stakingMsgForChain("bbn-1", msg.redelegate("a", "v", "w", "ubbn", 5n)).typeUrl).toBe(WRAPPED_REDELEGATE);
    const claim = msg.withdrawRewards("a", "v");
    expect(stakingMsgForChain("bbn-1", claim)).toBe(claim);
  });

  it("round-trips through protobuf as field 1", () => {
    const m = stakingMsgForChain("bbn-1", msg.redelegate("bbn1a", "bbnvaloper1b", "bbnvaloper1c", "ubbn", 7n));
    const bytes = registry.encode(m);
    expect(bytes[0]).toBe(10);
    expect(registry.decode({ typeUrl: m.typeUrl, value: bytes })).toEqual(m.value);
  });

  // bbn-1 tx EDFB64410B4842EB06ACD5062CF0BDE3A40E2112564A5C3E572E7E36F98E35EA, accepted with code 0.
  it("produces amino sign bytes that verify against a transaction accepted on mainnet", async () => {
    const m = stakingMsgForChain("bbn-1", msg.delegate("bbn1jw3x7tt47x388h74jkc0qj8y09mdqz8kv7nls3", "bbnvaloper1zfjgkjjrkjdz8p67jdy3ytj3nty9afg9ncmfu3", amount.denom, 1244099n));
    const doc = makeSignDoc([aminoTypes.toAmino(m)], { amount: [{ denom: "ubbn", amount: "1970" }], gas: "281317" }, "bbn-1", "", 358755, 649);
    const signature = Secp256k1Signature.fromFixedLength(fromBase64("r52GBWg8S6qK40W+hRkWym36V9oYtDVrvJf/PH6tGwhaDaWacm41sLa4qVbdz3A3B2MRKmuuzjPqt7VuvTrUtw=="));
    const pubkey = fromBase64("A6mk0xkk06I2JFWLtlA3Ot3n4FDpi7ohzXgkDblw8Ys1");
    expect(await Secp256k1.verifySignature(signature, sha256(serializeSignDoc(doc)), pubkey)).toBe(true);
    expect(aminoTypes.fromAmino(aminoTypes.toAmino(m))).toEqual(m);
  });

  it("describes wrapped messages to the signer by their content", () => {
    const decoded = (m: ReturnType<typeof stakingMsgForChain>) => ({ typeUrl: m.typeUrl, value: registry.decode({ typeUrl: m.typeUrl, value: registry.encode(m) }) });
    const delegate = summarize(decoded(stakingMsgForChain("bbn-1", msg.delegate("a", "bbnvaloper1x", "ubbn", 30n))));
    expect(delegate).toMatchObject({ kind: "delegate", typeUrl: WRAPPED_DELEGATE, fields: { validator: "bbnvaloper1x" }, coins: [{ denom: "ubbn", amount: "30" }] });
    const redelegate = summarize(stakingMsgForChain("bbn-1", msg.redelegate("a", "s", "d", "ubbn", 1n)));
    expect(redelegate).toMatchObject({ kind: "redelegate", fields: { from: "s", to: "d" } });
  });

  it("treats a wrapper with no inner message as unknown instead of throwing", () => {
    expect(unwrapStakingMsg({ typeUrl: WRAPPED_DELEGATE, value: {} })).toBeUndefined();
    expect(summarize({ typeUrl: WRAPPED_DELEGATE, value: registry.decode({ typeUrl: WRAPPED_DELEGATE, value: new Uint8Array() }) }).kind).toBe("unknown");
  });
});
