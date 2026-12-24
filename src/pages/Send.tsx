import { useQuery } from "@tanstack/react-query";
import { getCw20Info } from "@/lib/cosmos/rest";
import { AlertTriangle, ArrowLeftRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PayRequestButtons, type ChosenAmount } from "@/components/PayRequest";
import { toast } from "@/components/Toaster";
import { requestChain, reselectToken, type PaymentRequest } from "@/lib/payreq";
import { Amount, Fiat } from "@/components/Amount";
import { PageHeader } from "@/components/layout/AppShell";
import { RecipientInput, useDogtagResolution, useRecipientError } from "@/components/RecipientInput";
import { requestTx } from "@/components/TxModal";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { useAddress, useBalances, useCw20Balances, usePrices } from "@/hooks/queries";
import { useT } from "@/i18n";
import { feeCurrencyOf, type ChainInfo } from "@/lib/chains/types";
import { msg, reservedFee } from "@/lib/cosmos/tx";
import { fromBaseUnits, memoLooksSecret, shortDenom, toBaseUnits, toNumber } from "@/lib/format";
import { useAllChains, useChainsStore, useEnabledChains, useSelectedChain } from "@/state/chains";
import { usePostQuantum } from "@/state/wallet";
import { checkAddress } from "@/lib/address";

export interface TokenOption {
  key: string;
  denom: string;
  symbol: string;
  decimals: number;
  amount: bigint;
  coinGeckoId?: string;
  cw20?: string;
}

export function useTokenOptions(chain: ChainInfo, address?: string): { options: TokenOption[]; loading: boolean; cw20Loading: boolean } {
  const balances = useBalances(chain, address);
  const cw20 = useCw20Balances(chain, address);
  const options = useMemo(() => {
    const bank: TokenOption[] = (balances.data ?? []).map((b) => ({
      key: b.denom,
      denom: b.denom,
      symbol: b.asset.coinDenom,
      decimals: b.asset.coinDecimals,
      amount: b.amount,
      coinGeckoId: b.asset.coinGeckoId,
    }));
    const cws: TokenOption[] = cw20
      .filter((q) => q.data && q.data.amount > 0n)
      .map((q) => ({
        key: `cw20:${q.data!.token.contract}`,
        denom: `cw20:${q.data!.token.contract}`,
        symbol: q.data!.token.symbol,
        decimals: q.data!.token.decimals,
        amount: q.data!.amount,
        cw20: q.data!.token.contract,
      }));
    return [...bank, ...cws];
  }, [balances.data, cw20]);
  return { options, loading: balances.isLoading, cw20Loading: cw20.some((q) => q.isLoading) };
}

/** Kept back from the maximum amount of `denom` when it also pays the fees. */
export function useFeeReserve(chain: ChainInfo, denom: string | undefined): bigint {
  const postQuantum = usePostQuantum();
  return feeCurrencyOf(chain).coinMinimalDenom === denom ? reservedFee(chain, 300_000, postQuantum) : 0n;
}

export function SendPage() {
  const t = useT();
  const chain = useSelectedChain();
  const address = useAddress(chain);
  const [params] = useSearchParams();
  const { options, loading, cw20Loading } = useTokenOptions(chain, address);
  const droppedCw20 = useChainsStore((s) => s.droppedCw20[chain.chainId]);
  const dismissDroppedCw20 = useChainsStore((s) => s.dismissDroppedCw20);
  // The token a payment request named, until the token list shows whether it is held.
  const requestedToken = useRef<string | null>(null);
  const [tokenKey, setTokenKey] = useState(params.get("denom") ?? "");
  const [recipient, setRecipient] = useState(params.get("to") ?? "");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const selectChain = useChainsStore((s) => s.selectChain);
  const enabledChains = useEnabledChains();

  useEffect(() => {
    if (!options.length || (cw20Loading && tokenKey.startsWith("cw20:"))) return;
    const next = reselectToken(options, tokenKey);
    if (next.clearAmount) setAmount("");
    if (next.tokenKey !== undefined) {
      if (requestedToken.current === tokenKey) toast.error(t("payreq.tokenNotHeld", { denom: shortDenom(tokenKey) }));
      setTokenKey(next.tokenKey);
    }
    requestedToken.current = null;
  }, [options, tokenKey, cw20Loading]);

  const token = options.find((o) => o.key === tokenKey);
  const price = usePrices(token?.coinGeckoId ? [token.coinGeckoId] : []).data?.[token?.coinGeckoId ?? ""];
  const recipientCheck = useRecipientError(recipient, chain, address);
  const dogtag = useDogtagResolution(recipient, chain);
  const everyChain = useAllChains();
  const check = recipient ? checkAddress(recipient, chain, everyChain) : undefined;
  const otherChain = check && !check.ok ? check.otherChain : undefined;
  // A Dogtags alias sends to its resolved address; a plain address sends to itself.
  const sendAddress = dogtag.isAlias ? dogtag.address : recipient;
  const recipientOk = dogtag.isAlias ? dogtag.status === "resolved" : !!recipient && !recipientCheck.error;
  const reserve = useFeeReserve(chain, token?.denom);
  const max = token && token.amount > reserve ? token.amount - reserve : 0n;

  let parsed: bigint | null = null;
  let amountError = "";
  if (amount && token) {
    try {
      parsed = toBaseUnits(amount, token.decimals);
      if (parsed <= 0n) amountError = t("send.error.zero");
      else if (parsed > token.amount) amountError = t("send.error.exceeds");
    } catch (e) {
      amountError = e instanceof Error ? e.message : String(e);
    }
  }
  // Saved decimals came from one endpoint when the token was added, and they scale what is signed.
  const liveCw20 = useQuery({
    queryKey: ["cw20-info", chain.chainId, token?.cw20],
    queryFn: () => getCw20Info(chain, token!.cw20!),
    enabled: !!token?.cw20,
    staleTime: 60_000,
    retry: 1,
  });
  const cw20Unconfirmed = !!token?.cw20 && liveCw20.data?.decimals !== token.decimals;
  const memoSuspicious = memoLooksSecret(memo);
  const valid = !!token && !!address && recipientOk && !!sendAddress && parsed !== null && !amountError && !memoSuspicious && !cw20Unconfirmed;

  // A request from a QR code or NFC fills the form; the user still reviews and signs.
  const applyRequest = (r: PaymentRequest, via: "qr" | "nfc", chosen?: ChosenAmount) => {
    const target = requestChain(r, chain, enabledChains);
    if (target.kind === "mismatch") {
      toast.error(t("payreq.chainMismatch", { chain: r.chainId ?? "" }));
      return;
    }
    if (target.kind === "unknown") {
      toast.error(t("payreq.unknownChain", { prefix: r.prefix }));
      return;
    }
    if (target.kind === "switch") {
      selectChain(target.chain.chainId);
      toast.info(t("payreq.otherChain", { chain: target.chain.chainName }));
    }
    const named = chosen?.tokenKey ?? r.denom;
    requestedToken.current = named && (target.kind === "switch" || !options.some((o) => o.key === named)) ? named : null;
    setRecipient(r.address);
    if (chosen) {
      setTokenKey(chosen.tokenKey);
      setAmount(chosen.amount);
      if (r.amount && (r.amount !== chosen.amount || (r.denom && r.denom !== chosen.tokenKey))) {
        toast.info(t("payreq.amountDiffers", { requested: `${r.amount} ${r.denom ?? ""}`.trim(), chosen: chosen.amount }));
      }
    } else {
      if (r.denom) setTokenKey(r.denom);
      if (r.amount) setAmount(r.amount);
    }
    // A memo belongs to one recipient, such as an exchange deposit tag.
    setMemo(r.memo ?? "");
    toast.success(t("payreq.filled", { via: via === "qr" ? "QR" : "NFC" }), t("payreq.checkAddress", { address: r.address }));
  };

  const tokenLabel = (o: TokenOption) => (o.cw20 ? `${o.symbol} (${t("assets.unverified")})` : o.symbol);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !token || !address || parsed === null || !sendAddress) return;
    const m = token.cw20 ? msg.cw20Transfer(address, token.cw20, sendAddress, parsed) : msg.send(address, sendAddress, token.denom, parsed);
    requestTx({
      chain,
      title: t("send.confirmTitle", { symbol: tokenLabel(token) }),
      msgs: [m],
      memo,
      denomInfo: { [token.denom]: { symbol: token.symbol, decimals: token.decimals } },
      onSuccess: () => {
        setAmount("");
        setMemo("");
      },
    });
  };

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title={t("send.title")} subtitle={t("send.subtitle", { chain: chain.chainName })} />
      <Card className="p-5 sm:p-6">
        <form onSubmit={submit} className="space-y-5">
          <Field label={t("send.token")}>
            <Select value={tokenKey} onChange={(e) => setTokenKey(e.target.value)} disabled={loading || options.length === 0}>
              {options.length === 0 && <option>{loading ? t("common.loading") : t("send.noTokens")}</option>}
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {tokenLabel(o)} — {fromBaseUnits(o.amount, o.decimals)}
                </option>
              ))}
            </Select>
          </Field>

          {!!droppedCw20?.length && (
            <Alert tone="warning" icon={<AlertTriangle className="size-4 text-warning" />}>
              {t("tokens.dropped", { contracts: droppedCw20.join(", ") })}{" "}
              <button type="button" className="font-medium text-rust hover:underline" onClick={() => dismissDroppedCw20(chain.chainId)}>{t("tokens.droppedDismiss")}</button>
            </Alert>
          )}
          <PayRequestButtons tokens={options.map((o) => ({ ...o, symbol: tokenLabel(o) }))} onRequest={applyRequest} />
          <RecipientInput value={recipient} onChange={setRecipient} onMemo={setMemo} chain={chain} own={address} dogtag={dogtag} />

          <Field
            label={t("send.amount")}
            error={amountError}
            hint={
              token && (
                <span className="flex justify-between">
                  <span>
                    {t("send.available")}: <Amount amount={token.amount} decimals={token.decimals} symbol={token.symbol} />
                  </span>
                  {parsed !== null && price !== undefined && <Fiat value={toNumber(parsed, token.decimals) * price} />}
                </span>
              )
            }
          >
            <Input
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
              invalid={!!amountError}
              className="text-lg font-semibold tabular"
              right={
                token && (
                  <>
                    <span className="text-sm text-muted">{token.symbol}</span>
                    <Button size="sm" variant="secondary" onClick={() => setAmount(fromBaseUnits(max, token.decimals))}>
                      {t("common.max")}
                    </Button>
                  </>
                )
              }
            />
          </Field>

          {!!token?.cw20 && !liveCw20.isLoading && cw20Unconfirmed && <Alert tone="warning">{t("send.cw20Unconfirmed")}</Alert>}
          <Field label={t("send.memo")} hint={t("send.memoHint")} error={memoSuspicious ? t("send.memoSecret") : undefined}>
            <Input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={256} autoComplete="off" spellCheck={false} />
          </Field>

          {otherChain && (
            <Alert tone="info" icon={<ArrowLeftRight className="size-4 text-muted" />}>
              <Link to={`/ibc?to=${encodeURIComponent(recipient)}`} className="font-medium text-rust hover:underline">{t("send.useIbc")}</Link>
            </Alert>
          )}
          {!token && !loading && (
            <Alert tone="warning" icon={<AlertTriangle className="size-4 text-warning" />}>{t("send.noTokensBody")}</Alert>
          )}

          <Button type="submit" size="lg" block disabled={!valid}>
            {t("common.continue")}
          </Button>
        </form>
      </Card>
    </div>
  );
}
