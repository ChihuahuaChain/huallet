import { useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveDenom, type ResolvedAsset } from "@/lib/assets";
import type { ChainInfo } from "@/lib/chains/types";
import {
  fetchDexParams,
  fetchPools,
  fetchPoolStates,
  HUAHUA,
} from "@/lib/dex/pools";
import { useAllChains } from "@/state/chains";

export function useDexPools(chain: ChainInfo) {
  return useQuery({
    queryKey: ["dex-pools", chain.chainId],
    queryFn: async () => fetchPoolStates(chain, await fetchPools(chain)),
    refetchInterval: 10_000,
  });
}

export function useDexParams(chain: ChainInfo) {
  return useQuery({ queryKey: ["dex-params", chain.chainId], queryFn: () => fetchDexParams(chain), staleTime: 5 * 60_000 });
}

export function useDexAssets(chain: ChainInfo, denoms: string[]) {
  const qc = useQueryClient();
  const all = useAllChains();
  const key = [...new Set([HUAHUA, ...denoms])].sort().join(",");
  return useQuery({
    queryKey: ["dex-assets", chain.chainId, key],
    queryFn: async () => {
      const list = key.split(",");
      const resolved = await Promise.all(list.map((d) => resolveDenom(qc, chain, all, d)));
      return Object.fromEntries(list.map((d, i) => [d, resolved[i]])) as Record<string, ResolvedAsset>;
    },
    enabled: denoms.length > 0,
    staleTime: 10 * 60_000,
  });
}
