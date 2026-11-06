import { describe, expect, it } from "vitest";
import type { ChainInfo } from "../chains/types";
import { WRAPPED_DELEGATE } from "./msgEpoching";
import { buildClaimRestake, feeReserve } from "./restake";

const cur = { coinDenom: "T", coinMinimalDenom: "utok", coinDecimals: 6, gasPriceStep: { low: 0.01, average: 0.025, high: 0.04 } };
const chain = (chainId: string, feeDenom = "utok") =>
  ({ chainId, stakeCurrency: cur, currencies: [cur], feeCurrencies: [{ ...cur, coinMinimalDenom: feeDenom }] }) as unknown as ChainInfo;

const DELEGATE = "/cosmos.staking.v1beta1.MsgDelegate";
const WITHDRAW = "/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward";

describe("buildClaimRestake", () => {
  const funded = 10n ** 12n;

  it("claims then re-stakes each reward in full for a funded account", () => {
    const { msgs, credit } = buildClaimRestake(chain("c-1"), "a", [{ validator: "v1", amount: 100n }, { validator: "v2", amount: 50n }], funded);
    expect(msgs.map((m) => m.typeUrl)).toEqual([WITHDRAW, DELEGATE, WITHDRAW, DELEGATE]);
    expect((msgs[1].value as { amount: { amount: string } }).amount.amount).toBe("100");
    expect(credit).toBe(150n);
  });

  it("holds the fee shortfall once across the batch", () => {
    const c = chain("c-1");
    const reserve = feeReserve(c);
    const { msgs } = buildClaimRestake(c, "a", [{ validator: "v1", amount: reserve - 1n }, { validator: "v2", amount: 10n }], 0n);
    expect(msgs).toHaveLength(2);
    expect((msgs[1].value as { validatorAddress: string; amount: { amount: string } }).validatorAddress).toBe("v2");
    expect((msgs[1].value as { amount: { amount: string } }).amount.amount).toBe("9");
  });

  it("builds nothing when rewards can't cover the fee", () => {
    expect(buildClaimRestake(chain("c-1"), "a", [{ validator: "v", amount: 1n }], 0n).msgs).toEqual([]);
  });

  it("does not reserve or credit when fees use another token", () => {
    const { msgs, credit } = buildClaimRestake(chain("c-1", "ufee"), "a", [{ validator: "v", amount: 1n }], 0n);
    expect(msgs).toHaveLength(2);
    expect(credit).toBe(0n);
  });

  it("uses the wrapped delegate on Babylon", () => {
    const { msgs } = buildClaimRestake(chain("bbn-1"), "a", [{ validator: "v", amount: 5n }], funded);
    expect(msgs.map((m) => m.typeUrl)).toEqual([WITHDRAW, WRAPPED_DELEGATE]);
  });
});
