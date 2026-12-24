import type { EncodeObject } from "@cosmjs/proto-signing";
import { feeCurrencyOf, stakeCurrencyOf, type ChainInfo } from "../chains/types";
import type { Delegation, Rewards } from "./rest";
import { msg, reservedFee } from "./tx";
import { stakingMsgForChain } from "./msgEpoching";

export function feeReserve(chain: ChainInfo, postQuantum: boolean): bigint {
  return reservedFee(chain, 400_000, postQuantum);
}

/**
 * When fees are paid in the staking token, the part of the reserve the current balance can't
 * cover and rewards must. A funded account re-stakes the full reward.
 */
export function restakeShortfall(chain: ChainInfo, available: bigint, postQuantum: boolean): bigint {
  if (feeCurrencyOf(chain).coinMinimalDenom !== stakeCurrencyOf(chain).coinMinimalDenom) return 0n;
  const reserve = feeReserve(chain, postQuantum);
  return available < reserve ? reserve - available : 0n;
}

export interface ValidatorReward {
  validator: string;
  amount: bigint;
}

/**
 * What may be re-staked: only validators that also appear in the delegations reply, once each, with
 * amounts capped at the reported total. An inflated reply can't direct a delegation elsewhere or
 * make it exceed what the chain says was earned.
 */
export function restakeableRewards(rewards: Rewards | undefined, delegations: Delegation[], denom: string): ValidatorReward[] {
  const whole = (v?: string) => BigInt((v ?? "0").split(".")[0] || "0");
  const delegated = new Set(delegations.filter((d) => BigInt(d.balance.amount) > 0n).map((d) => d.delegation.validator_address));
  let left = whole(rewards?.total?.find((c) => c.denom === denom)?.amount);
  return (rewards?.rewards ?? []).flatMap((r) => {
    if (!delegated.delete(r.validator_address)) return [];
    const reported = whole(r.reward.find((c) => c.denom === denom)?.amount);
    const amount = reported < left ? reported : left;
    left -= amount;
    return amount > 0n ? [{ validator: r.validator_address, amount }] : [];
  });
}

/** Claim from each validator and delegate the reward back, holding the fee shortfall once across the batch. */
export function buildClaimRestake(chain: ChainInfo, address: string, rewards: ValidatorReward[], available: bigint, postQuantum: boolean): { msgs: EncodeObject[]; credit: bigint } {
  const denom = stakeCurrencyOf(chain).coinMinimalDenom;
  let held = restakeShortfall(chain, available, postQuantum);
  let credit = 0n;
  const msgs = rewards.flatMap(({ validator, amount }) => {
    const keep = amount < held ? amount : held;
    const restaked = amount - keep;
    held -= keep;
    credit += amount;
    const claim = msg.withdrawRewards(address, validator);
    return restaked > 0n ? [claim, stakingMsgForChain(chain.chainId, msg.delegate(address, validator, denom, restaked))] : [claim];
  });
  // Rewards that would all go to the fee re-stake nothing, so there is no transaction to offer.
  if (msgs.length === rewards.length) return { msgs: [], credit: 0n };
  // Claimed rewards land before the delegations run, so they fund the re-stake themselves.
  const sameFeeDenom = feeCurrencyOf(chain).coinMinimalDenom === denom;
  return { msgs, credit: sameFeeDenom ? credit : 0n };
}
