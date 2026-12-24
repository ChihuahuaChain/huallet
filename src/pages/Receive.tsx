import { Check, CheckCircle2, ExternalLink, Tag, Usb } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/AppShell";
import { NfcReceive } from "@/components/PayRequest";
import { QrCode } from "@/components/QrCode";
import { useDogtagAlias } from "@/components/RecipientInput";
import { Alert, Badge, Button, Card, CopyButton, Skeleton, TokenIcon, copyText } from "@/components/ui";
import { useAccountChains, useAddress, useAddresses } from "@/hooks/queries";
import { useT } from "@/i18n";
import { explorerAccountUrl, type ChainInfo } from "@/lib/chains/types";
import { DOGTAGS_URL, dogtagsContract } from "@/lib/dogtags";
import { shortAddress } from "@/lib/format";
import { isBuiltinChain, useChainsStore, useEnabledChains, useSelectedChain } from "@/state/chains";
import { useWallet } from "@/state/wallet";

/** Lets a Ledger user compare the address on screen with the one the device derives. */
function LedgerAddressCheck({ chain, address }: { chain: ChainInfo; address: string }) {
  const t = useT();
  const showAddress = useWallet((s) => s.backend?.showAddress);
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState("");
  if (!showAddress) return null;

  const verify = async () => {
    setBusy(true);
    setError("");
    setVerified(false);
    try {
      if ((await showAddress(chain)) !== address) throw new Error(t("ledger.mismatch"));
      setVerified(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex w-full flex-col items-center gap-2">
      <Button variant="secondary" icon={<Usb className="size-4" />} loading={busy} onClick={verify}>{t("ledger.verify")}</Button>
      {verified && <div className="flex items-center gap-1.5 text-sm text-success"><CheckCircle2 className="size-4" /> {t("ledger.verified")}</div>}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}

export function ReceivePage() {
  const t = useT();
  const chain = useSelectedChain();
  const address = useAddress(chain);
  const chains = useEnabledChains();
  const addresses = useAddresses(chains);
  const unsupported = new Set(useAccountChains().unsupported.map((c) => c.chainId));
  const selectChain = useChainsStore((s) => s.selectChain);
  const explorer = address ? explorerAccountUrl(chain, address) : undefined;
  const alias = useDogtagAlias(chain, address);
  const hasDogtags = !!dogtagsContract(chain);
  const [copied, setCopied] = useState(false);
  const copyAddress = async () => {
    if (!address) return;
    await copyText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const link = "inline-flex h-11 items-center gap-2 rounded-full bg-fill px-5 text-[15px] font-semibold hover:bg-fill-2";

  return (
    <div>
      <PageHeader title={t("receive.title")} subtitle={t("receive.subtitle")} />
      <div className="grid gap-7 lg:grid-cols-2">
        <section className="flex flex-col items-center gap-5">
          {/* Drawn as a dog tag, hole included. */}
          <div className="flex w-full max-w-[20rem] flex-col items-center gap-4 rounded-[3rem] bg-surface px-7 pb-7 pt-5 text-center shadow-card">
            <span aria-hidden className="size-[22px] rounded-full border-2 border-line bg-bg" />
            {address ? <QrCode value={address} size={228} /> : <Skeleton className="size-[228px] rounded-2xl" />}
            <div className="min-w-0 max-w-full">
              {alias ? (
                <>
                  <div className="flex items-center justify-center gap-1">
                    <span className="truncate text-[2.125rem] font-bold leading-tight tracking-[-0.04em]">{alias}</span>
                    <CopyButton text={alias} />
                  </div>
                  <div className="text-sm text-muted">{t("receive.yourDogtag", { chain: chain.chainName })}</div>
                </>
              ) : (
                <div className="flex items-center justify-center gap-2 text-xl font-bold">
                  <TokenIcon src={chain.chainSymbolImageUrl} symbol={chain.chainName} size={26} />
                  {chain.chainName}
                  {!isBuiltinChain(chain.chainId) && <Badge tone="accent">{t("chains.custom")}</Badge>}
                </div>
              )}
              {!isBuiltinChain(chain.chainId) && <div className="text-xs text-muted">{chain.chainId}</div>}
            </div>
            <div className="break-all text-sm leading-relaxed text-muted">{address ?? "…"}</div>
          </div>

          <p className="max-w-sm whitespace-pre-line text-balance text-center text-sm text-muted">{t("receive.warning", { chain: chain.chainName })}</p>

          <div className="flex w-full max-w-sm flex-col items-center gap-3">
            <Button size="lg" block disabled={!address} onClick={copyAddress} icon={copied ? <Check className="size-5" /> : undefined}>
              {copied ? t("common.copied") : t("common.copyAddress")}
            </Button>
            <NfcReceive chain={chain} address={address} />
            {address && <LedgerAddressCheck key={`${chain.chainId}:${address}`} chain={chain} address={address} />}
            <div className="flex flex-wrap justify-center gap-2">
              {explorer && (
                <a href={explorer} target="_blank" rel="noopener noreferrer" className={link}>
                  <ExternalLink className="size-4" /> {t("receive.explorer")}
                </a>
              )}
              {hasDogtags && (
                <a href={DOGTAGS_URL} target="_blank" rel="noopener noreferrer" className={link}>
                  <Tag className="size-4" /> {alias ? t("receive.manageDogtag") : t("receive.getAlias")}
                </a>
              )}
            </div>
          </div>
        </section>

        <section className="min-w-0 space-y-3">
          <div className="px-1">
            <h2 className="text-xl font-bold">{t("receive.allAddresses")}</h2>
            <p className="mt-0.5 text-sm text-muted">{t("receive.allAddressesBody")}</p>
          </div>
          <Card className="p-1">
            {chains.map((c) => (
              <div key={c.chainId} className="flex items-center gap-1 rounded-xl pr-2 hover:bg-surface-2">
                <button onClick={() => selectChain(c.chainId)} aria-pressed={c.chainId === chain.chainId} className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
                  <TokenIcon src={c.chainSymbolImageUrl} symbol={c.chainName} size={38} />
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{c.chainName}</div>
                    <div className="truncate text-[13px] text-muted">{addresses[c.chainId] ? shortAddress(addresses[c.chainId]!, 14, 8) : unsupported.has(c.chainId) ? t("ledger.notSupported") : "…"}</div>
                  </div>
                </button>
                {addresses[c.chainId] && <CopyButton text={addresses[c.chainId]!} />}
              </div>
            ))}
          </Card>
        </section>
      </div>
    </div>
  );
}
