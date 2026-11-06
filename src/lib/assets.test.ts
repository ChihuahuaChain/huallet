import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markedSymbol, resolveDenom } from "./assets";
import { BUILTIN_CHAINS } from "./chains/builtin";
import { getDenomMetadata, getDenomTrace } from "./cosmos/rest";

vi.mock("./cosmos/rest", () => ({ getBalances: vi.fn(), getDenomMetadata: vi.fn(), getDenomTrace: vi.fn() }));
vi.mock("./chains/registry", () => ({ fetchRegistryAssets: async () => [], assetToCurrency: () => undefined, fetchIbcChannel: async () => undefined }));

const chain = { ...BUILTIN_CHAINS.find((c) => c.chainId === "chihuahua-1")!, registryName: undefined };
const custom = { ...chain, chainId: "site-chain-1" };

describe("resolveDenom", () => {
  beforeEach(() => vi.mocked(getDenomMetadata).mockReset());

  it("does not load an image from on-chain metadata of an unverified token", async () => {
    vi.mocked(getDenomMetadata).mockResolvedValue({
      base: "factory/chihuahua1creator/dust",
      display: "DUST",
      symbol: "DUST",
      name: "Dust",
      uri: "https://images.example/logo.png",
      denom_units: [{ denom: "DUST", exponent: 6 }],
    } as never);
    const asset = await resolveDenom(new QueryClient(), chain, [chain], "factory/chihuahua1creator/dust");
    expect(asset).toMatchObject({ coinDenom: "DUST", coinDecimals: 6, verified: false });
    expect(asset.coinImageUrl).toBeUndefined();
  });

  it("keeps the logo of the chain's own currency", async () => {
    const own = chain.currencies[0];
    const asset = await resolveDenom(new QueryClient(), chain, [chain], own.coinMinimalDenom);
    expect(asset.verified).toBe(true);
    expect(asset.coinImageUrl).toBe(own.coinImageUrl);
    expect(getDenomMetadata).not.toHaveBeenCalled();
  });

  it("does not verify a currency named by a chain that came from a site or by hand", async () => {
    const own = custom.currencies[0];
    const asset = await resolveDenom(new QueryClient(), custom, [custom], own.coinMinimalDenom);
    expect(asset).toMatchObject({ coinDenom: own.coinDenom, coinDecimals: own.coinDecimals, verified: false });
  });

  it("verifies the currency of a chain added from the registry", async () => {
    const fromRegistry = { ...custom, registryName: "somechain" };
    const asset = await resolveDenom(new QueryClient(), fromRegistry, [fromRegistry], fromRegistry.currencies[0].coinMinimalDenom);
    expect(asset.verified).toBe(true);
  });

  it("marks only unverified symbols", () => {
    const base = { coinDenom: "BTC", coinMinimalDenom: "ubtc", coinDecimals: 6 };
    expect(markedSymbol({ ...base, verified: false }, "Unverified")).toBe("BTC (Unverified)");
    expect(markedSymbol({ ...base, verified: true }, "Unverified")).toBe("BTC");
    expect(markedSymbol({ ...base, verified: false, bridged: true }, "Unverified")).toBe("BTC");
  });
});

describe("resolveDenom for look-alike IBC tokens", () => {
  const origin = { ...BUILTIN_CHAINS.find((c) => c.chainId === "cosmoshub-4")! };

  it("keeps neither the logo nor the price of the real token on a non-canonical path", async () => {
    vi.mocked(getDenomTrace).mockResolvedValue({ path: "transfer/channel-999", baseDenom: "uatom" });
    const asset = await resolveDenom(new QueryClient(), chain, [origin], "ibc/LOOKALIKE");
    expect(asset).toMatchObject({ coinDenom: "ATOM", verified: false, bridged: false });
    expect(asset.coinGeckoId).toBeUndefined();
    expect(asset.coinImageUrl).toBeUndefined();
  });

  it("ignores denom metadata with unusable decimals", async () => {
    vi.mocked(getDenomMetadata).mockResolvedValue({ denom_units: [{ denom: "x", exponent: 1.5 }], symbol: "X", display: "x" } as never);
    const asset = await resolveDenom(new QueryClient(), chain, [], "factory/a/x");
    expect(asset.coinDecimals).toBe(0);
  });
});
