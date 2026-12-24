import { describe, expect, it, vi } from "vitest";
import { memoryKV } from "../kv";
import { ML_DSA_65_FEATURE } from "../keyring/keyring";
import { BUILTIN_CHAINS } from "./builtin";
import { createMlDsa65Support, detectMlDsa65, withMlDsa65 } from "./postQuantum";
import { validateChainInfo } from "./validate";

const hub = BUILTIN_CHAINS.find((c) => c.chainId === "cosmoshub-4")!;

describe("ML-DSA-65 chain support", () => {
  it("reads it from the auth parameters", async () => {
    const reply = (params: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ params })));
    reply({ sig_verify_cost_secp256k1: "1000", sig_verify_cost_mldsa65: "750" });
    expect(await detectMlDsa65(hub)).toBe(true);
    reply({ sig_verify_cost_secp256k1: "1000" });
    expect(await detectMlDsa65(hub)).toBe(false);
    reply({ sig_verify_cost_mldsa65: "0" });
    expect(await detectMlDsa65(hub)).toBe(false);
    reply({ sig_verify_cost_mldsa65: 750 });
    expect(await detectMlDsa65(hub)).toBe(false);
    vi.restoreAllMocks();
  });

  it("never takes the feature from a chain description", () => {
    const claimed = { ...hub, features: ["cosmwasm", ML_DSA_65_FEATURE] };
    expect(validateChainInfo(claimed).features).toEqual(["cosmwasm"]);
    expect(withMlDsa65(claimed, false).features).toEqual(["cosmwasm"]);
    expect(withMlDsa65(claimed, true).features).toEqual(["cosmwasm", ML_DSA_65_FEATURE]);
  });

  it("remembers the answer, a negative one only briefly, and never a failure", async () => {
    let time = 0;
    let answer: boolean | Error = false;
    const detect = vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const support = createMlDsa65Support(memoryKV(), detect, () => time);

    expect(await support.supports(hub)).toBe(false);
    expect(await support.supports(hub)).toBe(false);
    expect(detect).toHaveBeenCalledTimes(1);

    time += 11 * 60_000;
    answer = new Error("offline");
    expect(await support.supports(hub)).toBe(false);
    answer = true;
    expect(await support.supports(hub)).toBe(true);
    expect(detect).toHaveBeenCalledTimes(3);

    time += 24 * 60 * 60_000;
    expect((await support.resolve(hub)).features).toContain(ML_DSA_65_FEATURE);
    expect(detect).toHaveBeenCalledTimes(3);
    // Other endpoints are another question.
    answer = false;
    expect(await support.supports({ ...hub, rest: "https://other.example" })).toBe(false);
  });

  it("keeps a chain that was found to support it while its nodes are unreachable", async () => {
    let time = 0;
    let answer: boolean | Error = true;
    const support = createMlDsa65Support(memoryKV(), async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }, () => time);
    expect(await support.supports(hub)).toBe(true);
    time += 8 * 24 * 60 * 60_000;
    answer = new Error("offline");
    expect(await support.supports(hub)).toBe(true);
    // Only a real answer changes it, and other endpoints start from nothing.
    expect(await support.supports({ ...hub, rest: "https://other.example" })).toBe(false);
    answer = false;
    expect(await support.supports(hub)).toBe(false);
    answer = new Error("offline");
    time += 11 * 60_000;
    expect(await support.supports(hub)).toBe(false);
  });

  it("asks once for concurrent callers", async () => {
    const detect = vi.fn(async () => true);
    const support = createMlDsa65Support(memoryKV(), detect);
    expect(await Promise.all([support.supports(hub), support.supports(hub), support.supports(hub)])).toEqual([true, true, true]);
    expect(detect).toHaveBeenCalledTimes(1);
  });
});
