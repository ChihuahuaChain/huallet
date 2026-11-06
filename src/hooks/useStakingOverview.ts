import { useQueries } from "@tanstack/react-query";
import type { ChainInfo } from "@/lib/chains/types";
import { stakeCurrencyOf } from "@/lib/chains/types";
import { restakeableRewards, type ValidatorReward } from "@/lib/cosmos/restake";
import { getDelegations, getRewards, getStakingApr, getUnbondings } from "@/lib/cosmos/rest";
import { useAddresses } from "./queries";

export interface ChainStaking {
  chain: ChainInfo;
  address?: string;
  staked: bigint;
  rewards: bigint;
  unbonding: bigint;
  validatorsWithRewards: string[];
  validatorRewards: ValidatorReward[];
  /** The chain sent a reply that couldn't be read, so these amounts are not real zeros. */
  failed?: boolean;
  apr?: number | null;
  isLoading: boolean;
}

const MIN = 60_000;

export function useStakingOverview(chains: ChainInfo[]): ChainStaking[] {
  const addresses = useAddresses(chains);
  const q = useQueries({
    queries: chains.flatMap((chain) => {
      const address = addresses[chain.chainId];
      return [
        { queryKey: ["delegations", chain.chainId, address], queryFn: () => getDelegations(chain, address!), enabled: !!address, refetchInterval: MIN },
        { queryKey: ["rewards", chain.chainId, address], queryFn: () => getRewards(chain, address!), enabled: !!address, refetchInterval: 30_000 },
        { queryKey: ["unbondings", chain.chainId, address], queryFn: () => getUnbondings(chain, address!), enabled: !!address, refetchInterval: MIN },
        { queryKey: ["apr", chain.chainId], queryFn: () => getStakingApr(chain).then((v) => v ?? null), staleTime: 30 * MIN },
      ];
    }),
  });

  return chains.map((chain, i) => {
    const [d, r, u, a] = q.slice(i * 4, i * 4 + 4);
    const denom = stakeCurrencyOf(chain).coinMinimalDenom;
    const base = {
      chain,
      address: addresses[chain.chainId],
      apr: a.data as number | null | undefined,
      isLoading: d.isLoading || r.isLoading || !addresses[chain.chainId],
      failed: d.isError || r.isError,
    };
    // Replies are remote data parsed during render: a bad one must only affect its own chain.
    try {
      const delegations = (d.data ?? []) as Awaited<ReturnType<typeof getDelegations>>;
      const rewards = r.data as Awaited<ReturnType<typeof getRewards>> | undefined;
      const unbondings = (u.data ?? []) as Awaited<ReturnType<typeof getUnbondings>>;
      const intPart = (s: string) => BigInt(s.split(".")[0] || "0");
      const validatorRewards = restakeableRewards(rewards, delegations, denom);
      return {
        ...base,
        staked: delegations.reduce((s, x) => s + BigInt(x.balance.amount), 0n),
        rewards: intPart(rewards?.total.find((c) => c.denom === denom)?.amount ?? "0"),
        unbonding: unbondings.reduce((s, x) => s + x.entries.reduce((t, e) => t + BigInt(e.balance), 0n), 0n),
        // Claiming needs only the rewards reply, unlike restaking.
        validatorsWithRewards: (rewards?.rewards ?? [])
          .filter((x) => intPart(x.reward.find((c) => c.denom === denom)?.amount ?? "0") > 0n)
          .map((x) => x.validator_address),
        validatorRewards,
      };
    } catch {
      return { ...base, staked: 0n, rewards: 0n, unbonding: 0n, validatorsWithRewards: [], validatorRewards: [], failed: true };
    }
  });
}
