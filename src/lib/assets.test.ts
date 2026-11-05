import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDenom } from "./assets";
import { BUILTIN_CHAINS } from "./chains/builtin";
import { getDenomMetadata } from "./cosmos/rest";

vi.mock("./cosmos/rest", () => ({ getBalances: vi.fn(), getDenomMetadata: vi.fn(), getDenomTrace: vi.fn() }));
vi.mock("./chains/registry", () => ({ fetchRegistryAssets: async () => [], assetToCurrency: () => undefined, fetchIbcChannel: async () => undefined }));

const chain = { ...BUILTIN_CHAINS.find((c) => c.chainId === "chihuahua-1")!, registryName: undefined };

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
});
