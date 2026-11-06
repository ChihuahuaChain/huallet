import { describe, expect, it } from "vitest";
import type { ChainInfo } from "./chains/types";
import { buildPaymentUri, parsePaymentRequest, requestChain, reselectToken } from "./payreq";

const ADDR = "chihuahua19rl4cm2hmr8afy4kldpxz3fka4jguq0al4qn7h";

describe("payment requests", () => {
  it("round-trips a full request", () => {
    const uri = buildPaymentUri({ address: ADDR, amount: "12.5", denom: "uhuahua", memo: "coffee & cake", chainId: "chihuahua-1" });
    expect(uri.startsWith(`cosmos:${ADDR}?`)).toBe(true);
    expect(parsePaymentRequest(uri)).toEqual({ address: ADDR, prefix: "chihuahua", amount: "12.5", denom: "uhuahua", memo: "coffee & cake", chainId: "chihuahua-1" });
  });

  it("takes a bare address and other wallets' schemes", () => {
    expect(parsePaymentRequest(`  ${ADDR}\n`)?.address).toBe(ADDR);
    expect(parsePaymentRequest(`chihuahua:${ADDR}`)?.address).toBe(ADDR);
    expect(parsePaymentRequest(`https://wallet.example/send/${ADDR}?amount=3`)).toMatchObject({ address: ADDR, amount: "3" });
    expect(parsePaymentRequest(`https://wallet.example/send?to=${ADDR}`)?.address).toBe(ADDR);
  });

  it("rejects junk and ignores bad amounts", () => {
    expect(parsePaymentRequest("hello")).toBeNull();
    expect(parsePaymentRequest("chihuahua1qqqq")).toBeNull();
    expect(parsePaymentRequest(`cosmos:${ADDR}?amount=-1`)?.amount).toBeUndefined();
    expect(parsePaymentRequest(`cosmos:${ADDR}?amount=1e9`)?.amount).toBeUndefined();
  });
});

describe("requestChain", () => {
  const chain = (chainId: string, prefix: string) => ({ chainId, bech32Config: { bech32PrefixAccAddr: prefix } }) as ChainInfo;
  const main = chain("chihuahua-1", "chihuahua");
  const test = chain("chihuahua-testnet-1", "chihuahua");
  const hub = chain("cosmoshub-4", "cosmos");
  const req = (prefix: string, chainId?: string) => ({ address: "x", prefix, chainId });

  it("stays on the current chain when the request fits it", () => {
    expect(requestChain(req("chihuahua"), main, [main, hub]).kind).toBe("current");
    expect(requestChain(req("chihuahua", "chihuahua-1"), main, [main, hub]).kind).toBe("current");
  });

  it("refuses a chain id it can't honour even when the prefix matches the current chain", () => {
    expect(requestChain(req("chihuahua", "chihuahua-testnet-1"), main, [main, hub]).kind).toBe("mismatch");
    expect(requestChain(req("chihuahua", "cosmoshub-4"), main, [main, hub]).kind).toBe("mismatch");
    expect(requestChain(req("cosmos", "chihuahua-1"), main, [main, hub]).kind).toBe("mismatch");
  });

  it("switches only to the enabled chain the request names", () => {
    expect(requestChain(req("chihuahua", "chihuahua-testnet-1"), main, [main, test])).toEqual({ kind: "switch", chain: test });
    expect(requestChain(req("cosmos", "cosmoshub-4"), main, [main, hub])).toEqual({ kind: "switch", chain: hub });
    expect(requestChain(req("cosmos"), main, [main, hub])).toEqual({ kind: "switch", chain: hub });
  });

  it("reports a prefix no enabled chain uses", () => {
    expect(requestChain(req("osmo"), main, [main, hub]).kind).toBe("unknown");
  });
});

describe("reselectToken", () => {
  const options = [{ key: "uatom" }, { key: "uosmo" }];

  it("clears the amount when the Send form falls back to another token", () => {
    expect(reselectToken(options, "uhuahua")).toEqual({ tokenKey: "uatom", clearAmount: true });
  });

  it("clears the amount when the IBC source chain changes, even if the token key still exists", () => {
    expect(reselectToken(options, "uosmo", true)).toEqual({ tokenKey: undefined, clearAmount: true });
    expect(reselectToken([], "uosmo", true)).toEqual({ tokenKey: undefined, clearAmount: true });
  });

  it("keeps the amount while the token stays valid and on the first selection", () => {
    expect(reselectToken(options, "uosmo")).toEqual({ tokenKey: undefined, clearAmount: false });
    expect(reselectToken(options, "")).toEqual({ tokenKey: "uatom", clearAmount: false });
    expect(reselectToken([], "uosmo")).toEqual({ tokenKey: undefined, clearAmount: false });
  });
});
