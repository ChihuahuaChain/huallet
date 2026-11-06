import type { EncodeObject } from "@cosmjs/proto-signing";
import { feeCurrencyOf, stakeCurrencyOf, type ChainInfo } from "../chains/types";
import { computeFee, msg } from "./tx";
import { stakingMsgForChain } from "./msgEpoching";

export function feeReserve(chain: ChainInfo): bigint {
  return BigInt(computeFee(feeCurrencyOf(chain), "high", 400_000).amount[0].amount);
}

/**
 * When fees are paid in the staking token, the part of the reserve the current balance can't
 * cover and rewards must. A funded account re-stakes the full reward.
 */
export function restakeShortfall(chain: ChainInfo, available: bigint): bigint {
  if (feeCurrencyOf(chain).coinMinimalDenom !== stakeCurrencyOf(chain).coinMinimalDenom) return 0n;
  const reserve = feeReserve(chain);
  return available < reserve ? reserve - available : 0n;
}

export interface ValidatorReward {
  validator: string;
  amount: bigint;
}

/** Claim from each validator and delegate the reward back, holding the fee shortfall once across the batch. */
export function buildClaimRestake(chain: ChainInfo, address: string, rewards: ValidatorReward[], available: bigint): { msgs: EncodeObject[]; credit: bigint } {
  const denom = stakeCurrencyOf(chain).coinMinimalDenom;
  let held = restakeShortfall(chain, available);
  const msgs = rewards.flatMap(({ validator, amount }) => {
    const keep = amount < held ? amount : held;
    held -= keep;
    const restaked = amount - keep;
    return restaked > 0n
      ? [msg.withdrawRewards(address, validator), stakingMsgForChain(chain.chainId, msg.delegate(address, validator, denom, restaked))]
      : [];
  });
  // Claimed rewards land before the delegations run, so they fund the re-stake themselves.
  const sameFeeDenom = feeCurrencyOf(chain).coinMinimalDenom === denom;
  return { msgs, credit: sameFeeDenom ? rewards.reduce((sum, r) => sum + r.amount, 0n) : 0n };
}
