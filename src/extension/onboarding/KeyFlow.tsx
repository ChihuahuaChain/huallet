import { Download, MonitorSmartphone, ShieldPlus, Sparkles, Usb } from "lucide-react";
import { useEffect, useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { useT } from "@/i18n";
import { keyring } from "@/extension/popup/keyring";
import type { NewKey } from "@/lib/keyring/keyring";
import { useEnabledChains } from "@/state/chains";
import { canScanQr } from "@/lib/native";
import { ImportTransfer } from "./ImportTransfer";
import { LedgerConnect } from "./LedgerConnect";
import { ImportSecret, NameAndPassword, ShowMnemonic, VerifyMnemonic } from "./parts";

type Step = "choose" | "postQuantum" | "show" | "verify" | "import" | "ledger" | "finish" | "transfer" | "transferPassword";

export function KeyFlow({
  withPassword,
  defaultName,
  onComplete,
  onCompleteMany,
  onCancel,
}: {
  withPassword: boolean;
  defaultName: string;
  onComplete: (key: NewKey, password: string) => Promise<void>;
  /** Accounts transferred from another Huallet; offered only where the camera can scan. */
  onCompleteMany?: (keys: NewKey[], password: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const t = useT();
  const [step, setStep] = useState<Step>("choose");
  const [pending, setPending] = useState<Omit<NewKey, "name"> | null>(null);
  const [mnemonic, setMnemonic] = useState("");
  const [transferred, setTransferred] = useState<NewKey[] | null>(null);
  const [finishOrigin, setFinishOrigin] = useState<"verify" | "import" | "ledger">("import");
  const canTransfer = !!onCompleteMany && canScanQr();
  // Post-quantum accounts stay out of sight until Chihuahua accepts them. From then on restoring one is always
  // possible, and a new one is offered while an enabled chain accepts it.
  const [pqOffered, setPqOffered] = useState(false);
  useEffect(() => {
    let stale = false;
    void keyring.postQuantumOffered().then((ok) => !stale && setPqOffered(ok), () => {});
    return () => {
      stale = true;
    };
  }, []);
  const enabledChains = useEnabledChains();
  const [pqChains, setPqChains] = useState<string[] | null>(null);
  const [postQuantum, setPostQuantum] = useState(false);
  useEffect(() => {
    let stale = false;
    void keyring.mlDsa65Chains(enabledChains).then(
      (ids) => {
        if (!stale) setPqChains(enabledChains.filter((c) => ids.includes(c.chainId)).map((c) => c.chainName));
      },
      () => {
        if (!stale) setPqChains([]);
      },
    );
    return () => {
      stale = true;
    };
  }, [enabledChains]);

  const backToChoose = () => {
    setMnemonic("");
    setPending(null);
    setTransferred(null);
    setPostQuantum(false);
    setStep("choose");
  };
  const backFromSecret = () => {
    setMnemonic("");
    setStep(postQuantum ? "postQuantum" : "choose");
  };
  const toFinish = (origin: typeof finishOrigin, key: Omit<NewKey, "name">) => {
    setFinishOrigin(origin);
    setPending(postQuantum ? { ...key, algo: "ml_dsa_65" } : key);
    setStep("finish");
  };

  if (step === "choose") {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {/* First on the phone: most people set Huallet up on the computer first. */}
        {canTransfer && (
          <button onClick={() => setStep("transfer")} className="group text-left sm:col-span-2">
            <Card className="flex h-full items-center gap-4 p-5 transition-colors group-hover:bg-surface-2">
              <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-fill text-fg">
                <MonitorSmartphone className="size-5" />
              </div>
              <div>
                <div className="text-lg font-semibold">{t("transfer.import.choose")}</div>
                <p className="mt-0.5 text-sm text-muted">{t("transfer.import.chooseBody")}</p>
              </div>
            </Card>
          </button>
        )}
        <button onClick={() => setStep("show")} className="group text-left">
          <Card className="h-full p-5 transition-colors group-hover:bg-surface-2">
            <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-accent text-accent-fg">
              <Sparkles className="size-5" />
            </div>
            <div className="text-lg font-semibold">{t("onboarding.choose.create")}</div>
            <p className="mt-1 text-sm text-muted">{t("onboarding.choose.createBody")}</p>
          </Card>
        </button>
        <button onClick={() => setStep("import")} className="group text-left">
          <Card className="h-full p-5 transition-colors group-hover:bg-surface-2">
            <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-fill text-fg">
              <Download className="size-5" />
            </div>
            <div className="text-lg font-semibold">{t("onboarding.choose.import")}</div>
            <p className="mt-1 text-sm text-muted">{t("onboarding.choose.importBody")}</p>
          </Card>
        </button>
        <button onClick={() => setStep("ledger")} className="group text-left sm:col-span-2">
          <Card className="flex h-full items-center gap-4 p-5 transition-colors group-hover:bg-surface-2">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-fill text-fg">
              <Usb className="size-5" />
            </div>
            <div>
              <div className="text-lg font-semibold">{t("ledger.choose")}</div>
              <p className="mt-0.5 text-sm text-muted">{t("ledger.chooseBody")}</p>
            </div>
          </Card>
        </button>
        {pqOffered && <button
          onClick={() => {
            setPostQuantum(true);
            setStep("postQuantum");
          }}
          className="group text-left sm:col-span-2"
        >
          <Card className="flex h-full items-center gap-4 p-5 transition-colors group-hover:bg-surface-2">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-fill text-fg">
              <ShieldPlus className="size-5" />
            </div>
            <div>
              <div className="text-lg font-semibold">{t("pq.choose")}</div>
              <p className="mt-0.5 text-sm text-muted">{t("pq.chooseBody")}</p>
            </div>
          </Card>
        </button>}
        {onCancel && (
          <button onClick={onCancel} className="text-sm text-muted hover:text-fg sm:col-span-2">
            {t("common.cancel")}
          </button>
        )}
      </div>
    );
  }

  return (
    <Card className="p-5 sm:p-7">
      {step === "postQuantum" && (
        <div className="space-y-5">
          <h2 className="text-xl font-semibold">{t("pq.choose")}</h2>
          <p className="text-sm text-muted">{t("pq.intro.body")}</p>
          {pqChains && (pqChains.length ? (
            <Alert tone="info" title={t("pq.intro.chains", { chains: pqChains.join(", ") })}>
              {t("pq.intro.elsewhere")}
            </Alert>
          ) : (
            <Alert tone="info" title={t("pq.intro.noneTitle")}>
              {t("pq.intro.noneBody")}
            </Alert>
          ))}
          <Alert tone="warning" icon={<Usb className="size-4 text-warning" />} title={t("pq.intro.ledgerTitle")}>{t("pq.intro.ledgerBody")}</Alert>
          <p className="text-sm text-muted">{t("pq.intro.limits")}</p>
          <div className="grid gap-2">
            {!!pqChains?.length && (
              <>
                <Button block onClick={() => setStep("show")}>{t("pq.intro.create")}</Button>
                <p className="text-center text-xs text-muted">{t("pq.intro.createHint")}</p>
              </>
            )}
            <Button block variant="secondary" onClick={() => setStep("import")}>{t("pq.intro.import")}</Button>
          </div>
          <button onClick={backToChoose} className="text-sm text-muted hover:text-fg">{t("common.back")}</button>
        </div>
      )}
      {step === "show" && (
        <ShowMnemonic
          postQuantum={postQuantum}
          onBack={backFromSecret}
          onNext={(m) => {
            setMnemonic(m);
            setStep("verify");
          }}
        />
      )}
      {step === "verify" && (
        <VerifyMnemonic
          mnemonic={mnemonic}
          onBack={() => {
            setMnemonic("");
            setStep("show");
          }}
          onVerified={() => toFinish("verify", { type: "mnemonic", secret: mnemonic, backedUp: true })}
          onSkip={() => toFinish("verify", { type: "mnemonic", secret: mnemonic, backedUp: false })}
        />
      )}
      {step === "import" && (
        <ImportSecret
          pointToPostQuantum={pqOffered}
          postQuantum={postQuantum}
          onBack={backFromSecret}
          onNext={(k) => toFinish("import", k)}
        />
      )}
      {step === "ledger" && (
        <LedgerConnect
          onBack={backToChoose}
          onNext={(k) => toFinish("ledger", k)}
        />
      )}
      {step === "transfer" && onCompleteMany && (
        <ImportTransfer
          onBack={backToChoose}
          confirmLabel={withPassword ? () => t("common.continue") : undefined}
          onKeys={async (keys) => {
            if (withPassword) {
              setTransferred(keys);
              setStep("transferPassword");
            } else {
              await onCompleteMany(keys, "");
            }
          }}
        />
      )}
      {step === "transferPassword" && transferred && onCompleteMany && (
        <NameAndPassword
          withPassword
          withName={false}
          defaultName={transferred[0].name}
          submitLabel={t("onboarding.password.submit")}
          onBack={() => setStep("transfer")}
          onSubmit={(_name, password) => onCompleteMany(transferred, password)}
        />
      )}
      {step === "finish" && pending && (
        <NameAndPassword
          withPassword={withPassword}
          defaultName={defaultName}
          submitLabel={withPassword ? t("onboarding.password.submit") : t("accounts.add")}
          onBack={() => setStep(finishOrigin)}
          onSubmit={(name, password) => onComplete({ ...pending, name }, password)}
        />
      )}
    </Card>
  );
}
