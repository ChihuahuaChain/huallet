import { useMemo } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { appStateStorage, rehydrateOnStorageChange } from "@/lib/kv";
import { BUILTIN_CHAINS, BUILTIN_CHAIN_IDS, CHIHUAHUA_CHAIN_ID, DEFAULT_ENABLED_CHAIN_IDS } from "@/lib/chains/builtin";
import type { ChainInfo } from "@/lib/chains/types";
import { validateChainInfo } from "@/lib/chains/validate";
import { isCw20Metadata, safeCw20Symbol } from "@/lib/cosmos/rest";

export interface Cw20Token {
  contract: string;
  symbol: string;
  name: string;
  decimals: number;
}

interface ChainsState {
  customChains: ChainInfo[];
  enabledChainIds: string[];
  selectedChainId: string;
  cw20Tokens: Record<string, Cw20Token[]>;
  /** Contracts of saved tokens whose data no longer passes the checks, per chain, until the user has seen the notice. */
  droppedCw20: Record<string, string[]>;
  addCustomChain: (chain: ChainInfo) => void;
  removeCustomChain: (chainId: string) => void;
  setEnabled: (chainId: string, enabled: boolean) => void;
  selectChain: (chainId: string) => void;
  addCw20: (chainId: string, token: Cw20Token) => void;
  removeCw20: (chainId: string, contract: string) => void;
  dismissDroppedCw20: (chainId: string) => void;
}

const withSafeSymbol = (t: Cw20Token): Cw20Token => ({ ...t, symbol: safeCw20Symbol(t.symbol, t.contract) });

export const useChainsStore = create<ChainsState>()(
  persist(
    (set, get) => ({
      customChains: [],
      enabledChainIds: DEFAULT_ENABLED_CHAIN_IDS,
      selectedChainId: CHIHUAHUA_CHAIN_ID,
      cw20Tokens: {},
      droppedCw20: {},
      addCustomChain: (input) => {
        const chain = validateChainInfo(input);
        if (BUILTIN_CHAIN_IDS.has(chain.chainId)) throw new Error(`${chain.chainId} is already built in`);
        set((s) => ({
          customChains: [...s.customChains.filter((c) => c.chainId !== chain.chainId), chain],
          enabledChainIds: s.enabledChainIds.includes(chain.chainId) ? s.enabledChainIds : [...s.enabledChainIds, chain.chainId],
        }));
      },
      removeCustomChain: (chainId) =>
        set((s) => ({
          customChains: s.customChains.filter((c) => c.chainId !== chainId),
          enabledChainIds: s.enabledChainIds.filter((id) => id !== chainId),
          selectedChainId: s.selectedChainId === chainId ? CHIHUAHUA_CHAIN_ID : s.selectedChainId,
        })),
      setEnabled: (chainId, enabled) => {
        const s = get();
        if (!enabled && s.enabledChainIds.length <= 1) return;
        const enabledChainIds = enabled
          ? [...new Set([...s.enabledChainIds, chainId])]
          : s.enabledChainIds.filter((id) => id !== chainId);
        set({
          enabledChainIds,
          selectedChainId: !enabled && s.selectedChainId === chainId ? enabledChainIds[0] : s.selectedChainId,
        });
      },
      selectChain: (chainId) => set({ selectedChainId: chainId }),
      addCw20: (chainId, token) =>
        set((s) => ({
          cw20Tokens: {
            ...s.cw20Tokens,
            [chainId]: [...(s.cw20Tokens[chainId] ?? []).filter((t) => t.contract !== token.contract), withSafeSymbol(token)],
          },
        })),
      removeCw20: (chainId, contract) =>
        set((s) => ({
          cw20Tokens: { ...s.cw20Tokens, [chainId]: (s.cw20Tokens[chainId] ?? []).filter((t) => t.contract !== contract) },
        })),
      dismissDroppedCw20: (chainId) =>
        set((s) => ({ droppedCw20: Object.fromEntries(Object.entries(s.droppedCw20).filter(([id]) => id !== chainId)) })),
    }),
    {
      name: "huallet:chains",
      version: 1,
      storage: createJSONStorage(() => appStateStorage),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ChainsState>;
        const customChains = (p.customChains ?? []).flatMap((c) => {
          try {
            return [validateChainInfo(c)];
          } catch {
            return [];
          }
        });
        const droppedCw20: Record<string, string[]> = { ...p.droppedCw20 };
        const cw20Tokens = Object.fromEntries(
          Object.entries(p.cw20Tokens ?? {}).map(([id, list]) => {
            const saved = Array.isArray(list) ? list : [];
            const dropped = saved.filter((t) => !isCw20Metadata(t)).map((t) => t?.contract).filter((c) => typeof c === "string");
            if (dropped.length) droppedCw20[id] = [...new Set([...(droppedCw20[id] ?? []), ...dropped])];
            return [id, saved.filter(isCw20Metadata).map(withSafeSymbol)];
          }),
        );
        return { ...current, ...p, customChains, cw20Tokens, droppedCw20 };
      },
    },
  ),
);

rehydrateOnStorageChange(useChainsStore);

export function allChains(custom: ChainInfo[]): ChainInfo[] {
  return [...BUILTIN_CHAINS, ...custom];
}

export function useAllChains(): ChainInfo[] {
  const custom = useChainsStore((s) => s.customChains);
  return allChains(custom);
}

export function useEnabledChains(): ChainInfo[] {
  const custom = useChainsStore((s) => s.customChains);
  const enabled = useChainsStore((s) => s.enabledChainIds);
  // Stable while the stored lists are, so it can be an effect dependency.
  return useMemo(() => allChains(custom).filter((c) => enabled.includes(c.chainId)), [custom, enabled]);
}

export function useSelectedChain(): ChainInfo {
  const chains = useEnabledChains();
  const selected = useChainsStore((s) => s.selectedChainId);
  return chains.find((c) => c.chainId === selected) ?? chains[0] ?? BUILTIN_CHAINS[0];
}

export function isBuiltinChain(chainId: string): boolean {
  return BUILTIN_CHAIN_IDS.has(chainId);
}
