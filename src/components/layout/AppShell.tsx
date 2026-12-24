import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  ChevronDown,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  House,
  Landmark,
  Layers,
  LogOut,
  Network,
  Plus,
  QrCode,
  Repeat,
  Send,
  Settings,
  SlidersHorizontal,
  Usb,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSwipeTabs } from "@/hooks/useSwipeTabs";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { isMobileView } from "@/extension/popup/view";
import { useT, type MessageKey } from "@/i18n";
import { useAddress, useChainSupported } from "@/hooks/queries";
import { explorerAccountUrl } from "@/lib/chains/types";
import { shortAddress } from "@/lib/format";
import { useChainsStore, useEnabledChains, useSelectedChain } from "@/state/chains";
import { useSettings } from "@/state/settings";
import { usePostQuantum, useWallet } from "@/state/wallet";
import { version } from "../../../package.json";
import { Logo } from "../Logo";
import { TxModalHost } from "../TxModal";
import { AddressAvatar } from "../AddressAvatar";
import { Alert, Badge, CopyButton, TokenIcon, cx } from "../ui";

// `mobileOnly` entries (the in-app dApp browser) only exist on the Android app,
// where the native plugin backing them is present.
// `mobile` entries make up the tab bar, which holds four: Swap gives its place to
// Apps on Android and stays one tap away on the home screen.
const NAV: Array<{ to: string; key: MessageKey; icon: typeof House; mobile?: boolean | "browser"; mobileOnly?: boolean }> = [
  { to: "/", key: "nav.dashboard", icon: House, mobile: true },
  { to: "/stake", key: "nav.stake", icon: Layers, mobile: true },
  { to: "/swap", key: "nav.swap", icon: Repeat, mobile: "browser" },
  { to: "/apps", key: "nav.apps", icon: Compass, mobile: true, mobileOnly: true },
  { to: "/send", key: "nav.send", icon: Send },
  { to: "/receive", key: "nav.receive", icon: QrCode },
  { to: "/ibc", key: "nav.ibc", icon: ArrowLeftRight },
  { to: "/governance", key: "nav.governance", icon: Landmark },
  { to: "/chains", key: "nav.chains", icon: Network },
  { to: "/history", key: "nav.history", icon: History, mobile: true },
  { to: "/settings", key: "nav.settings", icon: Settings },
];

function visibleNav() {
  return NAV.filter((n) => !n.mobileOnly || isMobileView());
}

function tabBarNav() {
  return visibleNav().filter((n) => n.mobile === true || (n.mobile === "browser" && !isMobileView()));
}

function useClickOutside(ref: React.RefObject<HTMLElement | null>, onOutside: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [ref, onOutside]);
}

export function Popover({ trigger, children, align = "right" }: { trigger: (open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false));
  // Opens upwards when the panel would reach under the tab bar and there is room above.
  useLayoutEffect(() => {
    if (!open || !ref.current || !panel.current) return setAbove(false);
    const anchor = ref.current.getBoundingClientRect();
    const height = panel.current.offsetHeight + 16;
    setAbove(anchor.bottom + height > window.innerHeight - 80 && anchor.top > height);
  }, [open]);
  return (
    <div ref={ref} className="relative min-w-0">
      <div className="min-w-0" onClick={() => setOpen((o) => !o)}>{trigger(open)}</div>
      {open && (
        <div ref={panel} className={cx("absolute z-40 w-72 rounded-2xl bg-surface p-2 shadow-pop", above ? "bottom-full mb-2" : "top-full mt-2", align === "right" ? "right-0" : "left-0")}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function WalletMenu() {
  const t = useT();
  const qc = useQueryClient();
  const { backend, name, isLedger, disconnect } = useWallet();
  const chain = useSelectedChain();
  const address = useAddress(chain);
  const explorer = address ? explorerAccountUrl(chain, address) : undefined;
  return (
    <Popover
      align="left"
      trigger={(open) => (
        <button className="flex h-11 min-w-0 max-w-full items-center gap-2.5 rounded-full pr-2" aria-expanded={open}>
          <AddressAvatar seed={name || "?"} size={34} />
          <span className="min-w-0 max-w-40 truncate text-[17px] font-semibold">{name}</span>
          <ChevronDown className="size-4 text-muted" />
        </button>
      )}
    >
      {(close) => (
        <div>
          <div className="flex items-center gap-3 px-2 py-2">
            <AddressAvatar seed={name || "?"} size={36} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{name}</div>
              <div className="flex items-center gap-1.5 text-xs text-muted">
                {t("wallet.via", { wallet: backend?.label ?? "" })}
                {isLedger && <Badge>Ledger</Badge>}
              </div>
            </div>
          </div>
          {address && (
            <div className="mx-2 mb-2 flex items-center gap-1 rounded-xl bg-surface-2 py-1 pl-3 pr-1">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{shortAddress(address, 14, 8)}</span>
              <CopyButton text={address} />
            </div>
          )}
          <div className="border-t border-line pt-1">
            {explorer && (
              <a href={explorer} target="_blank" rel="noopener noreferrer" onClick={close} className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-sm font-medium hover:bg-surface-2">
                <ExternalLink className="size-4" /> {t("receive.explorer")}
              </a>
            )}
            <p className="px-2 py-1.5 text-xs text-muted">{t("wallet.switchHint", { wallet: backend?.label ?? "" })}</p>
            <button
              onClick={() => {
                close();
                disconnect();
                qc.clear();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-sm font-medium text-danger hover:bg-surface-2"
            >
              <LogOut className="size-4" /> {t("wallet.disconnect")}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

export function ChainSwitcher({ iconOnly = false }: { iconOnly?: boolean }) {
  const t = useT();
  const chains = useEnabledChains();
  const selected = useSelectedChain();
  const select = useChainsStore((s) => s.selectChain);
  const backend = useWallet((s) => s.backend);
  return (
    <Popover
      trigger={(open) => (
        <button
          className="flex h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-fill pl-1.5 pr-2.5 hover:bg-fill-2"
          aria-expanded={open}
          aria-label={`${t("chains.select")}: ${selected.chainName}`}
          title={selected.chainName}
        >
          <TokenIcon src={selected.chainSymbolImageUrl} symbol={selected.chainName} size={28} />
          {!iconOnly && <span className="min-w-0 truncate pl-1 text-sm font-semibold">{selected.chainName}</span>}
          <ChevronDown className="size-4 text-muted" />
        </button>
      )}
    >
      {(close) => (
        <div>
          <div className="px-2 pb-1 pt-1 text-[13px] font-medium text-muted">{t("chains.select")}</div>
          <div className="max-h-80 overflow-y-auto">
            {chains.map((c) => {
              const supported = backend?.supportsChain?.(c) ?? true;
              return (
                <button
                  key={c.chainId}
                  onClick={() => {
                    select(c.chainId);
                    close();
                  }}
                  className={cx("flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left hover:bg-surface-2", c.chainId === selected.chainId && "bg-surface-2")}
                >
                  <TokenIcon src={c.chainSymbolImageUrl} symbol={c.chainName} size={28} className={cx(!supported && "opacity-50")} />
                  <div className="min-w-0">
                    <div className={cx("truncate text-sm font-semibold", !supported && "text-muted")}>{c.chainName}</div>
                    <div className="truncate text-xs text-muted">{supported ? c.chainId : t("ledger.notSupported")}</div>
                  </div>
                </button>
              );
            })}
          </div>
          <Link to="/chains" onClick={close} className="mt-1 flex items-center gap-2 rounded-xl border-t border-line px-2 py-2 pt-2.5 text-sm font-medium hover:bg-surface-2">
            <Plus className="size-4" /> {t("chains.manage")}
          </Link>
        </div>
      )}
    </Popover>
  );
}

function UnsupportedChainBanner() {
  const t = useT();
  const chain = useSelectedChain();
  const postQuantum = usePostQuantum();
  if (useChainSupported(chain)) return null;
  if (postQuantum) {
    return (
      <div className="mb-4">
        <Alert tone="warning" title={t("pq.unsupportedChainTitle", { chain: chain.chainName })}>
          {t("pq.unsupportedChain")}
        </Alert>
      </div>
    );
  }
  return (
    <div className="mb-4">
      <Alert tone="warning" icon={<Usb className="size-4" />} title={t("ledger.unsupportedChainTitle", { chain: chain.chainName })}>
        {t("ledger.unsupportedChain")}
      </Alert>
    </div>
  );
}

function HideBalancesButton() {
  const t = useT();
  const { hideBalances, set } = useSettings();
  const label = t(hideBalances ? "shell.showBalances" : "shell.hideBalances");
  return (
    <button onClick={() => set({ hideBalances: !hideBalances })} aria-label={label} title={label} className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-fill">
      {hideBalances ? <EyeOff className="size-[21px]" strokeWidth={1.8} /> : <Eye className="size-[21px]" strokeWidth={1.8} />}
    </button>
  );
}

export function AppShell({ menu = <WalletMenu />, compact = false }: { menu?: ReactNode; compact?: boolean }) {
  const t = useT();
  const localKeys = useWallet((s) => s.backend?.id.startsWith("local:") ?? false);
  const mainRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const nav = visibleNav();
  const tabs = tabBarNav();
  useSwipeTabs(mainRef, tabs.map((n) => n.to));

  return (
    <div className="app-shell min-h-screen lg:flex">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line lg:flex">
        <div className="px-6 pb-5 pt-6">
          <Link to="/" aria-label="Huallet" className="inline-flex">
            <Logo size={40} />
          </Link>
        </div>
        <nav className="flex-1 space-y-1 px-3" aria-label="Main">
          {nav.map(({ to, key, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                cx(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium transition-colors",
                  isActive ? "bg-fill text-fg" : "text-muted hover:text-fg",
                )
              }
            >
              <Icon className="size-5" strokeWidth={1.9} />
              {t(key)}
            </NavLink>
          ))}
        </nav>
        <div className="px-6 pb-6 text-xs leading-relaxed text-muted">
          <div className="text-[13px] font-semibold text-fg">{t("shell.selfCustody")}</div>
          <p className="mt-1">{t(localKeys ? "shell.selfCustodyBodyLocal" : "shell.selfCustodyBody")}</p>
          <p className="mt-2">v{version}</p>
        </div>
      </aside>

      <div className="app-shell-body min-w-0 flex-1 pb-26 lg:pb-0">
        <header className="sticky top-0 z-30 bg-bg/80 backdrop-blur-xl">
          <div className={cx("mx-auto flex h-16 max-w-5xl items-center gap-1 lg:px-8", compact ? "px-3.5" : "px-4")}>
            {menu}
            <div className="flex-1" />
            <ChainSwitcher iconOnly={compact} />
            <HideBalancesButton />
            <Link to="/settings" aria-label={t("nav.settings")} title={t("nav.settings")} className="-mr-2 grid size-10 shrink-0 place-items-center rounded-full hover:bg-fill lg:hidden">
              <SlidersHorizontal className="size-[21px]" strokeWidth={1.8} />
            </Link>
          </div>
        </header>
        <main ref={mainRef} key={pathname} className={cx("swipe-page mx-auto min-h-[70vh] max-w-5xl overflow-x-clip lg:px-8 lg:py-8", compact ? "px-3.5 pb-4 pt-2" : "px-4 py-4")}>
          <UnsupportedChainBanner />
          <Outlet />
        </main>
      </div>

      <nav
        className="tab-bar fixed inset-x-4 bottom-3.5 z-30 mx-auto grid h-16 max-w-md auto-cols-fr grid-flow-col gap-0.5 rounded-full bg-bar p-1 shadow-pop backdrop-blur-xl backdrop-saturate-150 lg:hidden"
        aria-label="Main"
      >
        {tabs.map(({ to, key, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) =>
              cx(
                "flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-1 text-[11px] font-semibold tracking-normal transition-colors",
                isActive ? "bg-fill text-fg" : "text-muted hover:text-fg",
              )
            }
          >
            <Icon className="size-[21px] shrink-0" strokeWidth={1.9} />
            <span className="max-w-full truncate">{t(key)}</span>
          </NavLink>
        ))}
      </nav>
      <TxModalHost />
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4 px-1">
      <div className="min-w-0">
        <h1 className="text-[1.875rem] font-bold leading-tight tracking-[-0.04em] sm:text-4xl">{title}</h1>
        {subtitle && <p className="mt-1.5 text-[15px] text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
