import { describe, expect, it } from "vitest";
import type { ChainInfo } from "../chains/types";
import { WRAPPED_DELEGATE } from "./msgEpoching";
import type { Delegation, Rewards } from "./rest";
import { buildClaimRestake, feeReserve, restakeableRewards } from "./restake";
import { computeFee } from "./tx";

const cur = { coinDenom: "T", coinMinimalDenom: "utok", coinDecimals: 6, gasPriceStep: { low: 0.01, average: 0.025, high: 0.04 } };
const chain = (chainId: string, feeDenom = "utok") =>
  ({ chainId, stakeCurrency: cur, currencies: [cur], feeCurrencies: [{ ...cur, coinMinimalDenom: feeDenom }] }) as unknown as ChainInfo;

const DELEGATE = "/cosmos.staking.v1beta1.MsgDelegate";
const WITHDRAW = "/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward";

describe("buildClaimRestake", () => {
  const funded = 10n ** 12n;

  it("claims then re-stakes each reward in full for a funded account", () => {
    const { msgs, credit } = buildClaimRestake(chain("c-1"), "a", [{ validator: "v1", amount: 100n }, { validator: "v2", amount: 50n }], funded, false);
    expect(msgs.map((m) => m.typeUrl)).toEqual([WITHDRAW, DELEGATE, WITHDRAW, DELEGATE]);
    expect((msgs[1].value as { amount: { amount: string } }).amount.amount).toBe("100");
    expect(credit).toBe(150n);
  });

  it("holds the fee shortfall once across the batch", () => {
    const c = chain("c-1");
    const reserve = feeReserve(c, false);
    const { msgs } = buildClaimRestake(c, "a", [{ validator: "v1", amount: reserve - 1n }, { validator: "v2", amount: 10n }], 0n, false);
    expect(msgs.map((m) => m.typeUrl)).toEqual([WITHDRAW, WITHDRAW, DELEGATE]);
    expect((msgs[2].value as { validatorAddress: string; amount: { amount: string } }).validatorAddress).toBe("v2");
    expect((msgs[2].value as { amount: { amount: string } }).amount.amount).toBe("9");
  });

  it("holds more for a post-quantum account, whose transactions are larger", () => {
    const c = chain("c-1");
    const reserve = feeReserve(c, true);
    // Gas limit of a first delegation on Cosmos SDK 0.55, from a vesting account.
    expect(reserve).toBeGreaterThan(BigInt(computeFee(cur, "high", 553_561).amount[0].amount));
    const rewards = [{ validator: "v1", amount: reserve + 10n }];
    const restaked = (postQuantum: boolean) => (buildClaimRestake(c, "a", rewards, 0n, postQuantum).msgs[1].value as { amount: { amount: string } }).amount.amount;
    expect(restaked(true)).toBe("10");
    expect(BigInt(restaked(false))).toBe(reserve + 10n - feeReserve(c, false));
  });

  it("builds nothing when rewards can't cover the fee", () => {
    expect(buildClaimRestake(chain("c-1"), "a", [{ validator: "v", amount: 1n }], 0n, false).msgs).toEqual([]);
  });

  it("does not reserve or credit when fees use another token", () => {
    const { msgs, credit } = buildClaimRestake(chain("c-1", "ufee"), "a", [{ validator: "v", amount: 1n }], 0n, false);
    expect(msgs).toHaveLength(2);
    expect(credit).toBe(0n);
  });

  it("uses the wrapped delegate on Babylon", () => {
    const { msgs } = buildClaimRestake(chain("bbn-1"), "a", [{ validator: "v", amount: 5n }], funded, false);
    expect(msgs.map((m) => m.typeUrl)).toEqual([WITHDRAW, WRAPPED_DELEGATE]);
  });
});

describe("restakeableRewards", () => {
  const delegations = (...vals: string[]) => vals.map((v) => ({ delegation: { validator_address: v }, balance: { denom: "utok", amount: "5" } })) as Delegation[];
  const rewards = (total: string, ...rows: [string, string][]): Rewards => ({
    total: [{ denom: "utok", amount: total }],
    rewards: rows.map(([validator_address, amount]) => ({ validator_address, reward: [{ denom: "utok", amount }] })),
  });

  it("keeps rewards of delegated validators, in whole units", () => {
    expect(restakeableRewards(rewards("150.9", ["v1", "100.5"], ["v2", "50.4"]), delegations("v1", "v2"), "utok")).toEqual([
      { validator: "v1", amount: 100n },
      { validator: "v2", amount: 50n },
    ]);
  });

  it("ignores a validator the delegations reply does not list", () => {
    expect(restakeableRewards(rewards("150", ["evil", "100"], ["v2", "50"]), delegations("v2"), "utok")).toEqual([{ validator: "v2", amount: 50n }]);
  });

  it("caps amounts at the reported total and counts a validator once", () => {
    expect(restakeableRewards(rewards("120", ["v1", "100"], ["v2", "50"]), delegations("v1", "v2"), "utok")).toEqual([
      { validator: "v1", amount: 100n },
      { validator: "v2", amount: 20n },
    ]);
    expect(restakeableRewards(rewards("500", ["v1", "100"], ["v1", "100"]), delegations("v1"), "utok")).toEqual([{ validator: "v1", amount: 100n }]);
  });

  it("offers nothing until both replies are in", () => {
    expect(restakeableRewards(undefined, delegations("v1"), "utok")).toEqual([]);
    expect(restakeableRewards(rewards("100", ["v1", "100"]), [], "utok")).toEqual([]);
  });

  it("counts a reward consumed by the fee shortfall as credit only because it is still claimed", () => {
    const c = chain("c-1");
    const reserve = feeReserve(c, false);
    const { msgs, credit } = buildClaimRestake(c, "a", [{ validator: "v1", amount: reserve - 1n }, { validator: "v2", amount: 10n }], 0n, false);
    expect(msgs.filter((m) => m.typeUrl === WITHDRAW).map((m) => (m.value as { validatorAddress: string }).validatorAddress)).toEqual(["v1", "v2"]);
    expect(credit).toBe(reserve + 9n);
  });
});
