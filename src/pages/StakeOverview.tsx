import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { Amount, Fiat } from "@/components/Amount";
import { PageHeader } from "@/components/layout/AppShell";
import { SortSelect } from "@/components/SortSelect";
import { Button, Card, Skeleton, TokenIcon } from "@/components/ui";
import { useAccountChains, usePrices } from "@/hooks/queries";
import { useStakingOverview } from "@/hooks/useStakingOverview";
import { useLocale, useT } from "@/i18n";
import { stakeCurrencyOf } from "@/lib/chains/types";
import { formatPercent, toNumber } from "@/lib/format";
import { useSortPref } from "@/state/settings";
import { RestakeRewardsButton } from "@/components/RestakeRewardsButton";
import { claimAll, UnreadableStakingNote, UnsupportedChainsNote } from "./Dashboard";
import { NymStakeEntry } from "./NymStake";

const STAKE_SORTS = ["default", "nameAsc", "nameDesc", "staked", "rewards", "apr"] as const;

export function StakeOverview() {
  const t = useT();
  const locale = useLocale();
  const { chains, unsupported } = useAccountChains();
  const overview = useStakingOverview(chains);
  const prices = usePrices(chains.map((c) => stakeCurrencyOf(c).coinGeckoId ?? "")).data ?? {};

  const fiat = (amount: bigint, chainIdx: number) => {
    const cur = stakeCurrencyOf(chains[chainIdx]);
    const p = cur.coinGeckoId ? prices[cur.coinGeckoId] : undefined;
    return p === undefined ? undefined : toNumber(amount, cur.coinDecimals) * p;
  };
  const sum = (pick: (i: number) => number | undefined) => chains.reduce((s, _c, i) => s + (pick(i) ?? 0), 0);
  const totalStaked = sum((i) => fiat(overview[i].staked, i));
  const totalRewards = sum((i) => fiat(overview[i].rewards, i));

  const [sort, setSort] = useSortPref("stake", STAKE_SORTS, "default");
  const rows = overview.map((s, i) => ({ s, i }));
  if (sort !== "default") {
    const byName = (a: (typeof rows)[number], b: (typeof rows)[number]) => a.s.chain.chainName.localeCompare(b.s.chain.chainName, locale, { sensitivity: "base" });
    const desc = (pick: (r: (typeof rows)[number]) => number | null | undefined) => (a: (typeof rows)[number], b: (typeof rows)[number]) =>
      (pick(b) ?? -1) - (pick(a) ?? -1) || byName(a, b);
    rows.sort(
      sort === "nameAsc" ? byName
      : sort === "nameDesc" ? (a, b) => -byName(a, b)
      : sort === "staked" ? desc((r) => fiat(r.s.staked, r.i))
      : sort === "rewards" ? desc((r) => fiat(r.s.rewards, r.i))
      : desc((r) => r.s.apr),
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t("stake.title")} subtitle={t("stake.subtitle")} />

      <Card className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 p-5">
        <div className="min-w-0">
          <div className="text-[15px] text-muted">{t("stake.totalStaked")}</div>
          <div className="mt-0.5 truncate text-[2.75rem] font-bold leading-[1.15] tracking-[-0.045em]"><Fiat value={totalStaked} /></div>
        </div>
        <div className="flex w-full items-baseline justify-between gap-3 border-t border-line pt-4 text-[15px] sm:w-auto sm:flex-col sm:items-end sm:gap-0.5 sm:border-0 sm:pt-0">
          <span className="text-muted">{t("stake.totalRewards")}</span>
          <span className="font-semibold sm:text-xl"><Fiat value={totalRewards} /></span>
        </div>
      </Card>

      <UnsupportedChainsNote chains={unsupported} />
      <UnreadableStakingNote staking={overview} />
      <NymStakeEntry chains={chains} />

      <section className="space-y-3">
        <div className="flex h-9 items-center justify-between gap-3 px-1">
          <h2 className="text-xl font-bold">{t("nav.chains")}</h2>
          <SortSelect value={sort} onChange={setSort} options={STAKE_SORTS.map((v) => ({ value: v, label: t(`sort.${v}`) }))} />
        </div>
        <Card className="p-1">
          {rows.map(({ s, i }) => {
            const cur = stakeCurrencyOf(s.chain);
            return (
              <div key={s.chain.chainId} className="rounded-xl hover:bg-surface-2">
                <Link to={`/stake/${encodeURIComponent(s.chain.chainId)}`} className="flex items-center gap-3 p-3" aria-label={`${s.chain.chainName}: ${t("stake.manage")}`}>
                  <TokenIcon src={s.chain.chainSymbolImageUrl} symbol={s.chain.chainName} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{s.chain.chainName}</div>
                    <div className="text-[13px] text-muted">
                      {cur.coinDenom}
                      {!!s.apr && <> · {t("stake.apr")} <span className="font-semibold text-success">{formatPercent(s.apr, locale, 1)}</span></>}
                    </div>
                  </div>
                  <div className="min-w-0 text-right">
                    {s.isLoading ? (
                      <Skeleton className="h-4 w-20" />
                    ) : s.failed ? (
                      <span className="text-sm text-warning">{t("stake.unavailable")}</span>
                    ) : s.staked > 0n ? (
                      <>
                        <Amount amount={s.staked} decimals={cur.coinDecimals} className="block truncate font-semibold" />
                        <div className="text-[13px] text-muted"><Fiat value={fiat(s.staked, i)} /></div>
                      </>
                    ) : null}
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-muted" />
                </Link>
                {s.rewards > 0n && (
                  <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3 min-[400px]:pl-[3.875rem]">
                    <span className="mr-auto min-w-0 text-[13px] text-muted">
                      {t("stake.rewards")} <Amount amount={s.rewards} decimals={cur.coinDecimals} className="font-semibold text-fg" />
                    </span>
                    <div className="ml-auto flex gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => claimAll(s, t("stake.claimTitle", { chain: s.chain.chainName }))}>
                        {t("stake.claim")}
                      </Button>
                      <RestakeRewardsButton staking={s} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </Card>
      </section>
    </div>
  );
}
