import { beforeEach, describe, expect, it } from "vitest";
import { useChainsStore } from "./chains";

const STORE = "huallet:chains";
const token = (contract: string, over: object = {}) => ({ contract, symbol: "WOOF", name: "Woof", decimals: 6, ...over });
const hydrate = async (state: object) => {
  localStorage.setItem(STORE, JSON.stringify({ state, version: 1 }));
  await useChainsStore.persist.rehydrate();
  return useChainsStore.getState();
};

describe("saved CW20 tokens", () => {
  beforeEach(() => {
    localStorage.clear();
    useChainsStore.setState({ cw20Tokens: {}, droppedCw20: {} });
  });

  it("drops a token with unusable decimals and records it for a notice", async () => {
    const s = await hydrate({ cw20Tokens: { "c-1": [token("good"), token("bad", { decimals: 19 })] } });
    expect(s.cw20Tokens["c-1"].map((t) => t.contract)).toEqual(["good"]);
    expect(s.droppedCw20).toEqual({ "c-1": ["bad"] });
  });

  it("keeps the notice after the token left storage, until dismissed", async () => {
    await hydrate({ cw20Tokens: { "c-1": [token("bad", { decimals: 19 })] } });
    useChainsStore.getState().removeCw20("c-1", "other");
    await useChainsStore.persist.rehydrate();
    expect(useChainsStore.getState().droppedCw20).toEqual({ "c-1": ["bad"] });
    useChainsStore.getState().dismissDroppedCw20("c-1");
    await useChainsStore.persist.rehydrate();
    expect(useChainsStore.getState().droppedCw20).toEqual({});
  });

  it("replaces a symbol that can read as part of an amount", async () => {
    const s = await hydrate({ cw20Tokens: { "c-1": [token("contract1abcdef", { symbol: "000 HUAHUA" })] } });
    expect(s.cw20Tokens["c-1"][0].symbol).toBe("CW20-ABCDEF");
    s.addCw20("c-1", token("contract2ghijkl", { symbol: "1 000" }));
    expect(useChainsStore.getState().cw20Tokens["c-1"][1].symbol).toBe("CW20-GHIJKL");
  });
});
