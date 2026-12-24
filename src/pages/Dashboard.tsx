import { ArrowDownLeft, ArrowUpRight, Check, Eye, EyeOff, Layers, ListFilter, Repeat, Search, ShieldPlus, ShieldQuestion, Usb, type LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { usePostQuantum } from "@/state/wallet";
import { Amount, Fiat, MASK } from "@/components/Amount";
import { Popover } from "@/components/layout/AppShell";
import { requestTx } from "@/components/TxModal";
import { Alert, Badge, Button, Card, EmptyState, IconHint, Input, Skeleton, TokenIcon, Toggle, cx } from "@/components/ui";
import { Mascot } from "@/components/Logo";
import { PromoCards } from "@/components/PromoCards";
import { useAccountChains, usePortfolio, usePrices } from "@/hooks/queries";
import { useStakingOverview, type ChainStaking } from "@/hooks/useStakingOverview";
import { useLocale, useT } from "@/i18n";
import { stakeCurrencyOf, type ChainInfo } from "@/lib/chains/types";
import { RestakeRewardsButton } from "@/components/RestakeRewardsButton";
import { formatFiat, toNumber } from "@/lib/format";
import { msg } from "@/lib/cosmos/tx";
import { useChainsStore } from "@/state/chains";
import { assetKey, useHiddenAssets } from "@/state/hiddenAssets";
import { SMALL_BALANCE, useSettings, useSortPref } from "@/state/settings";

export function claimAll(s: ChainStaking, title: string) {
  if (!s.address || s.validatorsWithRewards.length === 0) return;
  requestTx({
    chain: s.chain,
    title,
    msgs: s.validatorsWithRewards.map((v) => msg.withdrawRewards(s.address!, v)),
  });
}

/** A chain's staking reply couldn't be read, so totals leave it out rather than count it as real zeros. */
export function UnreadableStakingNote({ staking }: { staking: ChainStaking[] }) {
  const t = useT();
  const failed = staking.filter((s) => s.failed);
  if (failed.length === 0) return null;
  return <Alert tone="warning">{t("stake.unavailableChains", { chains: failed.map((s) => s.chain.chainName).join(", ") })}</Alert>;
}

/** Chains enabled in settings that the active account (Ledger or post-quantum) has no address on. */
export function UnsupportedChainsNote({ chains }: { chains: ChainInfo[] }) {
  const t = useT();
  const postQuantum = usePostQuantum();
  if (chains.length === 0) return null;
  const names = chains.map((c) => c.chainName).join(", ");
  if (postQuantum) return <Alert tone="info" icon={<ShieldPlus className="size-4 text-muted" />}>{t("pq.unsupportedChains", { chains: names })}</Alert>;
  return (
    <Alert tone="info" icon={<Usb className="size-4 text-muted" />}>
      {t("ledger.unsupportedChains", { chains: names })}
    </Alert>
  );
}

/** The headline total with its cents set back; locales put the currency sign on either side. */
function Total({ text }: { text: string }) {
  const m = /^(.*\d)([.,]\d{2})(\D*)$/.exec(text);
  if (!m) return <>{text}</>;
  return (
    <>
      {m[1]}
      <span className="text-muted">{m[2]}</span>
      {m[3]}
    </>
  );
}

/** What the total is made of: one bar split by value, with a legend that carries the figures. */
function Breakdown({ parts }: { parts: Array<{ label: string; value: number; color: string }> }) {
  // Hidden balances hide their proportions too.
  const hidden = useSettings((s) => s.hideBalances);
  const known = !hidden && parts.some((p) => p.value > 0);
  return (
    <div className="space-y-4">
      <div aria-hidden className="flex h-2 gap-[3px]">
        {known ? (
          parts.filter((p) => p.value > 0).map((p) => <div key={p.label} className={cx("min-w-2 basis-0 rounded-full", p.color)} style={{ flexGrow: p.value }} />)
        ) : (
          <div className="flex-1 rounded-full bg-fill" />
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm lg:grid-cols-4">
        {parts.map((p) => (
          <div key={p.label} className="flex min-w-0 items-center gap-2 lg:flex-wrap">
            <span aria-hidden className={cx("size-2 shrink-0 rounded-full", p.color)} />
            <dt className="truncate text-muted">{p.label}</dt>
            <dd className="ml-auto font-semibold lg:ml-0 lg:w-full lg:pl-4 lg:text-base"><Fiat value={p.value} /></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function QuickAction({ icon: Icon, label, onClick, primary }: { icon: LucideIcon; label: string; onClick: () => void; primary?: boolean }) {
  return (
    <button onClick={onClick} className="group flex min-w-0 flex-col items-center gap-2 text-[13px] font-medium lg:flex-1">
      <span className={cx("grid h-14 w-full place-items-center rounded-[1.125rem] transition group-active:scale-[0.97]", primary ? "bg-accent text-accent-fg group-hover:bg-huahua-400" : "bg-fill group-hover:bg-fill-2")}>
        <Icon className="size-6" strokeWidth={1.9} />
      </span>
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

const ASSET_SORTS = ["value", "nameAsc", "nameDesc", "chain", "verified", "unverified"] as const;

export function Dashboard() {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { fiat, hideBalances, hideSmallBalances, hideUnverified, set, showPrices } = useSettings();
  const { hidden, hide, unhide } = useHiddenAssets();
  const [showHidden, setShowHidden] = useState(false);
  const selectChain = useChainsStore((s) => s.selectChain);
  const { chains, unsupported } = useAccountChains();
  const portfolio = usePortfolio();
  const staking = useStakingOverview(chains);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // Shows the hide buttons, which would otherwise crowd every row on a touch screen.
  const [choosing, setChoosing] = useState(false);
  const [sort, setSort] = useSortPref("assets", ASSET_SORTS, "value");

  const geckoIds = useMemo(
    () => [...portfolio.flatMap((p) => p.balances.map((b) => b.asset.coinGeckoId ?? "")), ...chains.map((c) => stakeCurrencyOf(c).coinGeckoId ?? "")].filter(Boolean),
    [portfolio, chains],
  );
  const pricesQ = usePrices(geckoIds);
  const prices = pricesQ.data ?? {};
  // Without a price list the total is unknown, not zero.
  const priced = showPrices && !(pricesQ.isError && !pricesQ.data);
  const priceOf = (id?: string) => (id ? prices[id] : undefined);

  const rows = portfolio.flatMap((p) =>
    p.balances.map((b) => {
      const price = priceOf(b.asset.coinGeckoId);
      return { chain: p.chain, b, value: price !== undefined ? toNumber(b.amount, b.asset.coinDecimals) * price : undefined };
    }),
  );

  const totals = staking.reduce(
    (acc, s) => {
      const cur = stakeCurrencyOf(s.chain);
      const price = priceOf(cur.coinGeckoId);
      if (price === undefined) return acc;
      const v = (x: bigint) => toNumber(x, cur.coinDecimals) * price;
      return { staked: acc.staked + v(s.staked), rewards: acc.rewards + v(s.rewards), unbonding: acc.unbonding + v(s.unbonding) };
    },
    { staked: 0, rewards: 0, unbonding: 0 },
  );
  const available = rows.reduce((s, r) => s + (r.value ?? 0), 0);
  const total = available + totals.staked + totals.rewards + totals.unbonding;
  const loading = portfolio.some((p) => p.isLoading);
  // The headline total is formatted once here, both to render it and to shrink the font as the
  // string gets longer so a big number never overflows the hero.
  const totalStr = !priced || Number.isNaN(total) ? "—" : hideBalances ? MASK : formatFiat(total, fiat, locale);
  const totalSize =
    totalStr.length > 21 ? "text-2xl sm:text-3xl"
    : totalStr.length > 17 ? "text-3xl sm:text-4xl"
    : totalStr.length > 13 ? "text-4xl sm:text-5xl"
    : totalStr.length > 10 ? "text-5xl sm:text-6xl"
    : "text-[3.5rem] sm:text-6xl";

  const q = query.trim().toLowerCase();
  const hiddenSet = new Set(hidden);
  const filtered = rows
    .filter((r) => !hideSmallBalances || r.value === undefined || r.value >= SMALL_BALANCE[fiat])
    .filter((r) => !hideUnverified || r.b.asset.verified || r.b.asset.bridged)
    .filter((r) => !q || r.b.asset.coinDenom.toLowerCase().includes(q) || r.chain.chainName.toLowerCase().includes(q))
    .sort((a, b) => {
      const byValue = (b.value ?? -1) - (a.value ?? -1);
      const byName = a.b.asset.coinDenom.localeCompare(b.b.asset.coinDenom, locale, { sensitivity: "base" });
      const trusted = (r: typeof a) => (r.b.asset.verified || r.b.asset.bridged ? 1 : 0);
      switch (sort) {
        case "nameAsc": return byName || byValue;
        case "nameDesc": return -byName || byValue;
        case "chain": return a.chain.chainName.localeCompare(b.chain.chainName, locale, { sensitivity: "base" }) || byValue;
        case "verified": return trusted(b) - trusted(a) || byValue;
        case "unverified": return trusted(a) - trusted(b) || byValue;
        default: return byValue;
      }
    });
  const visible = filtered.filter((r) => !hiddenSet.has(assetKey(r.chain.chainId, r.b.denom)));
  const hiddenRows = filtered.filter((r) => hiddenSet.has(assetKey(r.chain.chainId, r.b.denom)));

  const claimable = staking.filter((s) => s.rewards > 0n);

  const renderAsset = ({ chain, b, value }: (typeof filtered)[number], isHiddenRow: boolean) => {
    const key = assetKey(chain.chainId, b.denom);
    return (
      <div key={key} className={cx("group relative flex min-w-0 items-center rounded-xl hover:bg-surface-2", isHiddenRow && "opacity-60")}>
        <button
          onClick={() => {
            selectChain(chain.chainId);
            navigate(`/send?denom=${encodeURIComponent(b.denom)}`);
          }}
          className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left"
        >
          <div className="relative">
            <TokenIcon src={b.asset.coinImageUrl} symbol={b.asset.coinDenom} size={38} />
            <TokenIcon src={chain.chainSymbolImageUrl} symbol={chain.chainName} size={16} className="absolute -bottom-0.5 -right-0.5 ring-2 ring-surface" />
          </div>
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 items-center gap-1.5 font-semibold">
              <span className="truncate">{b.asset.coinDenom}</span>
              {!b.asset.verified && b.asset.bridged && <Badge tone="neutral" className="shrink-0">{t("assets.ibc")}</Badge>}
              {/* Icon only, so the token name keeps its space; the label shows on hover or tap. */}
              {!b.asset.verified && !b.asset.bridged && (
                <IconHint label={t("assets.unverified")} className="shrink-0 text-warning">
                  <ShieldQuestion className="size-4" />
                </IconHint>
              )}
            </div>
            <div className="truncate text-[13px] text-muted">{chain.chainName}</div>
          </div>
          {/* The amount gives way first (shrink-[4]) down to a 72px floor, so an absurd spam balance
              truncates instead of crushing the name or overlapping the badge. */}
          <div className="min-w-[72px] max-w-[40%] shrink-[4] text-right">
            {value !== undefined && showPrices ? (
              <>
                <div className="truncate font-semibold"><Fiat value={value} /></div>
                <Amount amount={b.amount} decimals={b.asset.coinDecimals} className="block truncate text-[13px] text-muted" />
              </>
            ) : (
              <Amount amount={b.amount} decimals={b.asset.coinDecimals} className="block truncate font-semibold" />
            )}
          </div>
        </button>
        <button
          onClick={() => (isHiddenRow ? unhide(key) : hide(key))}
          title={t(isHiddenRow ? "assets.unhide" : "assets.hide")}
          aria-label={t(isHiddenRow ? "assets.unhide" : "assets.hide")}
          className={cx("mr-1 size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-fill hover:text-fg", choosing ? "grid" : "hidden")}
        >
          {isHiddenRow ? <Eye className="size-5" /> : <EyeOff className="size-5" />}
        </button>
      </div>
    );
  };

  const assets = (
    <section className="min-w-0 space-y-3">
      <div className="flex h-9 items-center gap-1 px-1">
        <h2 className="flex-1 text-xl font-bold">{t("dashboard.assets")}</h2>
        {choosing ? (
          <Button size="sm" variant="secondary" onClick={() => setChoosing(false)}>{t("common.done")}</Button>
        ) : (
          <>
            <button
              onClick={() => {
                setSearchOpen(!searchOpen);
                setQuery("");
              }}
              className="grid size-9 place-items-center rounded-full text-muted hover:bg-fill hover:text-fg"
              aria-label={t("common.search")}
              aria-expanded={searchOpen}
              title={t("common.search")}
            >
              <Search className="size-5" />
            </button>
            <Popover
              trigger={(open) => (
                <button className="-mr-1.5 grid size-9 place-items-center rounded-full text-muted hover:bg-fill hover:text-fg" aria-label={t("assets.options")} aria-expanded={open} title={t("assets.options")}>
                  <ListFilter className="size-5" />
                </button>
              )}
            >
              {(close) => (
                <div className="text-[15px]">
                  <div className="px-3 pb-1 pt-1.5 text-[13px] font-medium text-muted">{t("common.sort")}</div>
                  {ASSET_SORTS.map((v) => (
                    <button
                      key={v}
                      aria-pressed={sort === v}
                      onClick={() => {
                        setSort(v);
                        close();
                      }}
                      className="flex h-10 w-full items-center justify-between rounded-xl px-3 text-left hover:bg-surface-2"
                    >
                      {t(`sort.${v}`)}
                      {sort === v && <Check className="size-4" strokeWidth={2.4} />}
                    </button>
                  ))}
                  <div className="mx-3 my-1.5 border-t border-line" />
                  <div className="px-3">
                    <Toggle checked={hideSmallBalances} onChange={(v) => set({ hideSmallBalances: v })} label={t("dashboard.hideSmall", { n: SMALL_BALANCE[fiat], currency: fiat.toUpperCase() })} />
                  </div>
                  <button
                    onClick={() => {
                      setChoosing(true);
                      close();
                    }}
                    className="mt-1 flex h-10 w-full items-center rounded-xl px-3 text-left hover:bg-surface-2"
                  >
                    {t("assets.choose")}
                  </button>
                </div>
              )}
            </Popover>
          </>
        )}
      </div>
      {searchOpen && (
        <Input
          autoFocus
          placeholder={t("common.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-11"
          aria-label={t("common.search")}
        />
      )}
      <Card className="p-1">
        {loading && rows.length === 0 &&
          [0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 p-3">
              <Skeleton className="size-[38px] rounded-full" />
              <Skeleton className="h-4 flex-1" />
            </div>
          ))}
        {!loading && visible.length === 0 && hiddenRows.length === 0 && (
          <EmptyState icon={<Mascot size={64} />} title={t("dashboard.empty")} action={<Button onClick={() => navigate("/receive")}>{t("nav.receive")}</Button>}>
            {t("dashboard.emptyBody")}
          </EmptyState>
        )}
        {visible.map((r) => renderAsset(r, false))}
        {hiddenRows.length > 0 && (
          <button onClick={() => setShowHidden((v) => !v)} className="flex h-10 items-center gap-2 px-3 text-[13px] font-medium text-muted hover:text-fg">
            {showHidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            {t(showHidden ? "dashboard.hideHidden" : "dashboard.showHidden", { n: hiddenRows.length })}
          </button>
        )}
        {showHidden && hiddenRows.map((r) => renderAsset(r, true))}
      </Card>
    </section>
  );

  const claimableRewards = (
    <section className="space-y-3">
      <h2 className="flex h-9 items-center px-1 text-xl font-bold">{t("dashboard.claimable")}</h2>
      <Card className="p-1">
        {claimable.length === 0 && (
          <EmptyState title={t("dashboard.noRewards")}>
            <Link to="/stake" className="font-semibold text-fg underline decoration-line underline-offset-4 hover:decoration-fg">{t("dashboard.startStaking")}</Link>
          </EmptyState>
        )}
        {claimable.map((s) => {
          const cur = stakeCurrencyOf(s.chain);
          return (
            <div key={s.chain.chainId} className="flex items-center gap-3 p-3">
              <TokenIcon src={s.chain.chainSymbolImageUrl} symbol={s.chain.chainName} size={38} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{s.chain.chainName}</div>
                <Amount amount={s.rewards} decimals={cur.coinDecimals} symbol={cur.coinDenom} className="block truncate text-[13px] text-muted" />
              </div>
              <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => claimAll(s, t("stake.claimTitle", { chain: s.chain.chainName }))}>
                  {t("stake.claim")}
                </Button>
                <RestakeRewardsButton staking={s} />
              </div>
            </div>
          );
        })}
      </Card>
    </section>
  );

  return (
    <div className="space-y-7">
      <section className="space-y-7 lg:rounded-3xl lg:bg-surface lg:p-8 lg:shadow-card">
        <div className="space-y-4 px-1 lg:px-0">
          <div>
            <h1 className="text-[15px] font-medium tracking-[-0.011em] text-muted">{t("dashboard.total")}</h1>
            <div className={cx("mt-0.5 truncate pb-1 font-bold leading-[1.1] tracking-[-0.045em]", totalSize)}>
              {priced && loading && total === 0 ? <Skeleton className="h-14 w-52" /> : <span className="tabular"><Total text={totalStr} /></span>}
            </div>
          </div>
          {priced && <Breakdown
            parts={[
              { label: t("dashboard.available"), value: available, color: "bg-accent" },
              { label: t("dashboard.staked"), value: totals.staked, color: "bg-fg" },
              { label: t("dashboard.rewards"), value: totals.rewards, color: "bg-coral" },
              { label: t("dashboard.unbonding"), value: totals.unbonding, color: "bg-rest" },
            ]}
          />}
        </div>
        <div className="grid grid-cols-4 gap-2.5">
          <QuickAction primary icon={ArrowUpRight} label={t("nav.send")} onClick={() => navigate("/send")} />
          <QuickAction icon={ArrowDownLeft} label={t("nav.receive")} onClick={() => navigate("/receive")} />
          <QuickAction icon={Repeat} label={t("nav.swap")} onClick={() => navigate("/swap")} />
          <QuickAction icon={Layers} label={t("nav.stake")} onClick={() => navigate("/stake")} />
        </div>
      </section>

      <PromoCards />

      <UnsupportedChainsNote chains={unsupported} />
      <UnreadableStakingNote staking={staking} />

      <div className="grid gap-7 lg:grid-cols-[1fr_360px]">
        {assets}
        {claimableRewards}
      </div>
    </div>
  );
}
