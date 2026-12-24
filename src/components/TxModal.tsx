import type { EncodeObject } from "@cosmjs/proto-signing";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { useBalanceOf, useAddress, usePrices } from "@/hooks/queries";
import { useLocale, useT, type MessageKey } from "@/i18n";
import { explorerTxUrl, feeCurrencyOf, type ChainInfo } from "@/lib/chains/types";
import { formatAmount, shortAddress, toNumber } from "@/lib/format";
import {
  computeFee,
  explainTxError,
  msgsToJson,
  signAndBroadcast,
  isGasOutlier,
  simulate,
  summarize,
  type BroadcastResult,
  type FeeLevel,
  type MsgSummary,
} from "@/lib/cosmos/tx";
import { useWallet } from "@/state/wallet";
import { Fiat } from "./Amount";
import { Mascot } from "./Logo";
import { toast } from "./Toaster";
import { Alert, Button, Input, Spinner, Tabs, cx, Modal } from "./ui";

export interface TxRequest {
  chain: ChainInfo;
  msgs: EncodeObject[];
  memo?: string;
  title: string;
  denomInfo?: Record<string, { symbol: string; decimals: number }>;
  /** Fee-denom amount the tx itself credits before it spends (e.g. rewards claimed in the same tx). */
  credit?: bigint;
  onSuccess?: (r: BroadcastResult) => void;
}

interface TxStore {
  request: TxRequest | null;
  open: (r: TxRequest) => void;
  close: () => void;
}

export const useTxStore = create<TxStore>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export const requestTx = (r: TxRequest) => useTxStore.getState().open(r);

export function TxModalHost() {
  const request = useTxStore((s) => s.request);
  const close = useTxStore((s) => s.close);
  if (!request) return null;
  return <TxModal key={JSON.stringify(request.msgs, (_k, v) => (typeof v === "bigint" ? v.toString() : v))} request={request} onClose={close} />;
}

export function useTxErrorText() {
  const t = useT();
  return (e: unknown) => {
    const code = explainTxError(e);
    const key = `tx.error.${code}` as MessageKey;
    const known = ["insufficient-funds", "account-not-found", "out-of-gas", "epoch-transition", "timeout", "network", "rejected"];
    return known.includes(code) ? t(key) : code;
  };
}

type DenomInfo = TxRequest["denomInfo"];

function coinText(c: { denom: string; amount: string }, chain: ChainInfo, denomInfo: DenomInfo, locale: string) {
  const cur = chain.currencies.find((x) => x.coinMinimalDenom === c.denom);
  const info = denomInfo?.[c.denom] ?? (cur ? { symbol: cur.coinDenom, decimals: cur.coinDecimals } : { symbol: c.denom, decimals: 0 });
  return { amount: formatAmount(c.amount, info.decimals, { locale, maxDecimals: info.decimals }), symbol: info.symbol };
}

/** What a transaction with a single amount moves, set large above its details. */
function AmountHero({ coin, chain, denomInfo }: { coin: { denom: string; amount: string }; chain: ChainInfo; denomInfo: DenomInfo }) {
  const locale = useLocale();
  const { amount, symbol } = coinText(coin, chain, denomInfo, locale);
  const cur = chain.currencies.find((x) => x.coinMinimalDenom === coin.denom);
  const price = usePrices(cur?.coinGeckoId ? [cur.coinGeckoId] : []).data?.[cur?.coinGeckoId ?? ""];
  const long = amount.length + symbol.length;
  return (
    <div className="pb-2 pt-1 text-center">
      <div className={cx("tabular font-bold leading-tight tracking-[-0.045em] [overflow-wrap:anywhere]", long > 20 ? "text-2xl" : long > 13 ? "text-[1.875rem]" : "text-[2.5rem]")}>
        {amount} <span className="inline-block max-w-full text-muted">{symbol}</span>
      </div>
      {cur && price !== undefined && <Fiat className="text-[15px] text-muted" value={toNumber(BigInt(coin.amount), cur.coinDecimals) * price} />}
    </div>
  );
}

/** `hero`: the amount is already shown above, so the row leaves it out. */
function MsgRow({ s, chain, denomInfo, hero }: { s: MsgSummary; chain: ChainInfo; denomInfo: DenomInfo; hero: boolean }) {
  const t = useT();
  const locale = useLocale();
  const fmt = (c: { denom: string; amount: string }) => {
    const { amount, symbol } = coinText(c, chain, denomInfo, locale);
    return `${amount} ${symbol}`;
  };
  const label = t(`tx.kind.${s.kind}` as MessageKey);
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-2 text-[15px]">
        <span className="font-semibold">{label}</span>
        {!hero && s.coins?.map((c, i) => (
          <span key={i} className="tabular font-semibold">
            {fmt(c)}
          </span>
        ))}
      </div>
      {s.kind === "cw20-send" && s.coins?.map((c, i) => (
        <p key={i} className="mt-1 text-right font-mono text-xs text-muted">{c.amount} {t("tx.baseUnits")}</p>
      ))}
      <dl className="mt-1.5 space-y-1.5 text-[15px]">
        {Object.entries(s.fields).map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted">{t(`tx.field.${k}` as MessageKey)}</dt>
            <dd className="min-w-0 break-all text-right font-medium" title={v}>
              {k === "option"
                ? t(`gov.option.${v}` as MessageKey)
                : k === "receive" && denomInfo?.[v]
                  ? denomInfo[v].symbol
                  : k === "minReceived" && denomInfo?.[s.fields.receive]
                    ? fmt({ denom: s.fields.receive, amount: v })
                    : v.length > 48
                      ? shortAddress(v, 16, 10)
                      : v}
            </dd>
          </div>
        ))}
      </dl>
      {s.kind === "unknown" && <p className="mt-2 font-mono text-xs text-muted">{s.typeUrl}</p>}
    </div>
  );
}

function TxModal({ request, onClose }: { request: TxRequest; onClose: () => void }) {
  const { chain, msgs, title } = request;
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const { backend, version } = useWallet();
  const address = useAddress(chain);
  const errorText = useTxErrorText();
  const feeCur = feeCurrencyOf(chain);
  const feeBalance = useBalanceOf(chain, address, feeCur.coinMinimalDenom);
  const prices = usePrices(feeCur.coinGeckoId ? [feeCur.coinGeckoId] : []);
  const [level, setLevel] = useState<FeeLevel>("average");
  const [gasOverride, setGasOverride] = useState<number | null>(null);
  const [gasEditing, setGasEditing] = useState(false);
  const [view, setView] = useState<"summary" | "raw">("summary");
  const [phase, setPhase] = useState<"review" | "signing" | "done" | "failed">("review");
  const [result, setResult] = useState<BroadcastResult | null>(null);
  const [failure, setFailure] = useState<string>("");
  const memo = request.memo ?? "";

  const sim = useQuery({
    queryKey: ["simulate", chain.chainId, backend?.id, version, msgsToJson(msgs), memo],
    queryFn: async () => simulate(chain, await backend!.getSigner(chain), msgs, memo),
    enabled: !!backend,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  // A fresh simulation clears any manual gas override so the estimate is shown again.
  useEffect(() => {
    setGasOverride(null);
    setGasEditing(false);
  }, [sim.data?.gasLimit]);

  const gasLimit = gasOverride ?? sim.data?.gasLimit;
  const fees = gasLimit
    ? (Object.fromEntries((["low", "average", "high"] as FeeLevel[]).map((l) => [l, computeFee(feeCur, l, gasLimit)])) as Record<FeeLevel, ReturnType<typeof computeFee>>)
    : undefined;
  const fee = fees?.[level];
  const feeAmount = fee ? BigInt(fee.amount[0].amount) : 0n;

  const summaries = msgs.map(summarize);
  // cw20 rows also spell out the raw amount next to the formatted one, so they keep both together.
  const heroCoin = summaries.length === 1 && summaries[0].coins?.length === 1 && summaries[0].kind !== "cw20-send" ? summaries[0].coins[0] : undefined;
  const spent = summaries
    .flatMap((s) => s.coins ?? [])
    .filter((c) => c.denom === feeCur.coinMinimalDenom)
    .reduce((a, c) => a + BigInt(c.amount), 0n);
  // The fee is deducted before any message runs, so it must come from the current balance alone;
  // amounts the tx spends may also be covered by what it credits first.
  const credit = request.credit ?? 0n;
  const insufficient = !!fee && (feeBalance < feeAmount || feeBalance + credit < feeAmount + spent);

  const approve = async () => {
    if (!backend || !fee) return;
    setPhase("signing");
    try {
      const r = await signAndBroadcast(chain, await backend.getSigner(chain), msgs, fee, memo);
      setResult(r);
      if (r.code === 0) {
        setPhase("done");
        toast.success(t("tx.success"), title);
        request.onSuccess?.(r);
      } else {
        setFailure(r.rawLog || `code ${r.code}`);
        setPhase("failed");
      }
    } catch (e) {
      setFailure(errorText(e));
      setPhase("failed");
    } finally {
      setTimeout(() => qc.invalidateQueries({ predicate: (q) => q.queryKey[1] === chain.chainId }), 1500);
    }
  };

  const txUrl = result ? explorerTxUrl(chain, result.txHash) : undefined;

  if (phase === "done" || phase === "failed") {
    const ok = phase === "done";
    return (
      <Modal open onClose={onClose} title={title} size="md" footer={<Button size="lg" block onClick={onClose}>{t("common.done")}</Button>}>
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          {ok ? <Mascot size={112} /> : <XCircle className="size-14 text-danger" strokeWidth={1.6} />}
          <div className="text-2xl font-bold tracking-[-0.035em]">{ok ? t("tx.success") : t("tx.failed")}</div>
          {ok ? <p className="text-[15px] text-muted">{t("tx.successBody")}</p> : <p className="max-w-md break-words text-sm text-muted">{failure}</p>}
          {result && (
            <div className="mt-2 w-full rounded-xl bg-surface-2 p-3 text-left text-xs">
              <div className="text-muted">{t("tx.hash")}</div>
              <div className="break-all font-mono">{result.txHash}</div>
            </div>
          )}
          {txUrl && (
            <a href={txUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-[15px] font-semibold underline decoration-line underline-offset-4 hover:decoration-fg">
              {t("tx.viewExplorer")} <ExternalLink className="size-4" />
            </a>
          )}
        </div>
      </Modal>
    );
  }

  const signing = phase === "signing";
  return (
    <Modal
      open
      onClose={signing ? () => {} : onClose}
      dismissable={!signing}
      title={title}
      size="md"
      footer={
        <div className="flex w-full flex-col gap-1 short:flex-row-reverse short:gap-2">
          <Button size="lg" block className="short:h-12 short:flex-1 short:rounded-full short:text-base" onClick={approve} loading={signing} disabled={!fee || insufficient || sim.isError}>
            {backend?.hardware ? t("tx.approveLedger") : backend && !backend.id.startsWith("local") ? t("tx.approveIn", { wallet: backend.label }) : t("tx.approve")}
          </Button>
          <Button variant="ghost" block className="short:h-12 short:w-auto" onClick={onClose} disabled={signing}>
            {t("common.cancel")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 short:space-y-3">
        {heroCoin && <AmountHero coin={heroCoin} chain={chain} denomInfo={request.denomInfo} />}

        <div className="divide-y divide-line rounded-2xl bg-surface-2">
          {view === "summary" ? (
            summaries.map((m, i) => <MsgRow key={i} s={m} chain={chain} denomInfo={request.denomInfo} hero={!!heroCoin} />)
          ) : (
            <pre className="max-h-64 overflow-auto p-4 font-mono text-xs leading-relaxed">{msgsToJson(msgs)}</pre>
          )}
          {memo && (
            <div className="flex justify-between gap-3 px-4 py-3 text-[15px]">
              <span className="text-muted">{t("tx.memo")}</span>
              <span className="min-w-0 break-words text-right font-medium [overflow-wrap:anywhere]">{memo}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 px-4 py-3 text-[15px]">
            <span className="text-muted">{t("tx.network")}</span>
            <span className="min-w-0 text-right font-medium">
              {chain.chainName} <span className="text-[13px] text-muted">{chain.chainId}</span>
            </span>
          </div>
        </div>

        <div className="flex justify-center">
          <Tabs value={view} onChange={setView} items={[{ value: "summary", label: t("tx.summary") }, { value: "raw", label: t("tx.raw") }]} />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted">{t("tx.fee")}</span>
            {sim.isLoading && <span className="flex items-center gap-2 text-muted"><Spinner className="size-4" /> {t("tx.estimating")}</span>}
            {sim.data && !gasEditing && (
              <button
                type="button"
                onClick={() => setGasEditing(true)}
                className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
              >
                {t("tx.gas", { gas: (gasLimit ?? sim.data.gasLimit).toLocaleString(locale) })}
                {gasOverride !== null && ` · ${t("tx.gasCustom")}`}
              </button>
            )}
            {sim.data && gasEditing && (
              <span className="flex items-center gap-1.5">
                <Input
                  className="h-7 w-28 text-xs tabular"
                  inputMode="numeric"
                  autoFocus
                  value={(gasOverride ?? sim.data.gasLimit).toString()}
                  onChange={(e) => {
                    const n = parseInt(e.target.value.replace(/[^0-9]/g, ""), 10);
                    setGasOverride(Number.isFinite(n) && n > 0 ? n : null);
                  }}
                  aria-label={t("tx.gasEdit")}
                />
                <button
                  type="button"
                  onClick={() => { setGasOverride(null); setGasEditing(false); }}
                  className="text-xs text-muted hover:text-fg"
                >
                  {t("tx.gasReset")}
                </button>
              </span>
            )}
          </div>
          {!!gasLimit && isGasOutlier(gasLimit, msgs.length) && <Alert tone="warning">{t("tx.gasOutlier")}</Alert>}
          {fees && (
            <div className="grid grid-cols-3 gap-2">
              {(["low", "average", "high"] as FeeLevel[]).map((l) => {
                const amt = BigInt(fees[l].amount[0].amount);
                const price = feeCur.coinGeckoId ? prices.data?.[feeCur.coinGeckoId] : undefined;
                return (
                  <button
                    key={l}
                    onClick={() => setLevel(l)}
                    aria-pressed={level === l}
                    className={cx(
                      "min-w-0 rounded-xl bg-surface-2 p-3 text-left transition",
                      level === l ? "ring-2 ring-inset ring-fg" : "hover:bg-fill",
                    )}
                  >
                    <div className="text-xs font-medium text-muted">{t(`tx.feeLevel.${l}`)}</div>
                    <div className="tabular text-sm font-semibold">
                      {formatAmount(amt, feeCur.coinDecimals, { locale })} <span className="text-xs text-muted">{feeCur.coinDenom}</span>
                    </div>
                    <Fiat className="text-xs text-muted" value={price !== undefined ? toNumber(amt, feeCur.coinDecimals) * price : undefined} />
                  </button>
                );
              })}
            </div>
          )}
          {sim.isError && (
            <Alert tone="danger" icon={<AlertTriangle className="size-4 text-danger" />} title={t("tx.simulationFailed")}>
              <span className="break-words">{errorText(sim.error)}</span>
            </Alert>
          )}
          {insufficient && (
            <Alert tone="danger" icon={<AlertTriangle className="size-4 text-danger" />} title={t("tx.error.insufficient-funds")}>
              {t("tx.insufficientBody", { symbol: feeCur.coinDenom })}
            </Alert>
          )}
        </div>

        <p className="text-xs text-muted">
          {signing && backend?.hardware
            ? t("tx.confirmOnLedger")
            : signing && backend && !backend.id.startsWith("local")
              ? t("tx.confirmInWallet", { wallet: backend.label })
              : t("tx.reviewNotice")}
        </p>
      </div>
    </Modal>
  );
}
