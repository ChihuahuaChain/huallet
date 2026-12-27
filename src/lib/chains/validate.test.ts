import { describe, expect, it } from "vitest";
import { BUILTIN_CHAINS } from "./builtin";
import { assertSameDecimals, validateChainInfo } from "./validate";
import { checkAddress } from "../address";

describe("validateChainInfo", () => {
  it("accepts every builtin chain unchanged", () => {
    for (const c of BUILTIN_CHAINS) expect(validateChainInfo(c).chainId).toBe(c.chainId);
  });
  it("rejects insecure or malformed configs", () => {
    const base = BUILTIN_CHAINS[0];
    expect(() => validateChainInfo({ ...base, rpc: "http://evil.example" })).toThrow(/RPC/);
    expect(() => validateChainInfo({ ...base, rest: "javascript:alert(1)" })).toThrow(/REST/);
    expect(() => validateChainInfo({ ...base, chainId: "bad id" })).toThrow(/chainId/);
    expect(() => validateChainInfo({ ...base, chainSymbolImageUrl: "http://x/y.png" })).toThrow();
    expect(() => validateChainInfo({ ...base, currencies: [{ ...base.currencies[0], coinDecimals: 99 }] })).toThrow();
  });
  it("requires image URLs to be strings", () => {
    const base = BUILTIN_CHAINS[0];
    expect(() => validateChainInfo({ ...base, chainSymbolImageUrl: ["https://x/y.png"] })).toThrow(/chainSymbolImageUrl/);
    expect(() => validateChainInfo({ ...base, chainSymbolImageUrl: 1 })).toThrow(/chainSymbolImageUrl/);
    expect(() => validateChainInfo({ ...base, currencies: [{ ...base.currencies[0], coinImageUrl: ["https://x/y.png"] }] })).toThrow(/coinImageUrl/);
    expect(validateChainInfo({ ...base, chainSymbolImageUrl: undefined }).chainSymbolImageUrl).toBeUndefined();
  });
  it("keeps only known bech32Config keys with string values", () => {
    const base = BUILTIN_CHAINS[0];
    const config = validateChainInfo({
      ...base,
      bech32Config: { bech32PrefixAccAddr: "abc", bech32PrefixValAddr: "abcval", bech32PrefixConsAddr: 7, extra: "x", __proto__: { y: 1 } },
    }).bech32Config;
    expect(config).toEqual({
      bech32PrefixAccAddr: "abc",
      bech32PrefixAccPub: "abcpub",
      bech32PrefixValAddr: "abcval",
      bech32PrefixValPub: "abcvaloperpub",
      bech32PrefixConsAddr: "abcvalcons",
      bech32PrefixConsPub: "abcvalconspub",
    });
  });
  it("accepts 18-decimal gas prices and rejects non-finite ones", () => {
    const base = BUILTIN_CHAINS[0];
    const fee = (step: { low: number; average: number; high: number }) => ({ ...base, feeCurrencies: [{ ...base.feeCurrencies[0], gasPriceStep: step }] });
    const dydx = { low: 12500000000, average: 12500000000, high: 20000000000 };
    expect(validateChainInfo(fee(dydx)).feeCurrencies[0].gasPriceStep).toEqual(dydx);
    expect(() => validateChainInfo(fee({ low: Infinity, average: Infinity, high: Infinity }))).toThrow(/gasPriceStep/);
    expect(() => validateChainInfo(fee({ low: -1, average: 1, high: 1 }))).toThrow(/gasPriceStep/);
  });
  it("accepts registry bech32 prefixes beyond plain alphanumerics", () => {
    const base = BUILTIN_CHAINS[0];
    for (const p of ["6x", "lava@", "addr_safro"]) {
      expect(validateChainInfo({ ...base, bech32Config: { ...base.bech32Config, bech32PrefixAccAddr: p } }).bech32Config.bech32PrefixAccAddr).toBe(p);
    }
    expect(() => validateChainInfo({ ...base, bech32Config: { ...base.bech32Config, bech32PrefixAccAddr: "did:com:" } })).toThrow(/bech32/);
    expect(() => validateChainInfo({ ...base, bech32Config: { ...base.bech32Config, bech32PrefixAccAddr: "Cosmos" } })).toThrow(/bech32/);
  });
  it("drops unsafe explorer templates", () => {
    expect(validateChainInfo({ ...BUILTIN_CHAINS[0], txExplorer: "javascript:${txHash}" }).txExplorer).toBeUndefined();
  });
});

describe("assertSameDecimals", () => {
  const base = BUILTIN_CHAINS[0];
  const as = (coinDecimals: number) => ({ ...base.feeCurrencies[0], coinDecimals });

  it("accepts every builtin chain, and a fee token that is not among the currencies", () => {
    for (const c of BUILTIN_CHAINS) expect(() => assertSameDecimals(c)).not.toThrow();
    expect(() => assertSameDecimals({ ...base, feeCurrencies: [{ ...as(18), coinMinimalDenom: "aother" }] })).not.toThrow();
  });

  it("refuses one token with two decimals, whichever lists hold it", () => {
    expect(() => assertSameDecimals({ ...base, feeCurrencies: [as(18)] })).toThrow(/uhuahua: coinDecimals/);
    expect(() => assertSameDecimals({ ...base, stakeCurrency: as(18) })).toThrow(/uhuahua: coinDecimals/);
    expect(() => assertSameDecimals({ ...base, currencies: [as(6), as(18)] })).toThrow(/uhuahua: coinDecimals/);
  });
});

describe("checkAddress", () => {
  it("detects addresses from other chains", () => {
    const chihuahua = BUILTIN_CHAINS[0];
    const r = checkAddress("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4", chihuahua, BUILTIN_CHAINS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.otherChain?.chainId).toBe("cosmoshub-4");
    expect(checkAddress("cosmos1notvalid", chihuahua).ok).toBe(false);
  });
});
