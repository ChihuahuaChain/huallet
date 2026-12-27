import { registerPlugin } from "@capacitor/core";
import type { WalletCore } from "@/extension/background/core";

interface ProviderRequestEvent {
  /** The sending document's origin, as the WebView reports it (never trusted from the page). */
  origin: string;
  /** Names the document to answer: replies go back only to the one that asked. */
  replyTo: string;
  /** JSON of { id, method, params } exactly as the injected provider sent it. */
  message: string;
}

interface DappPlugin {
  open(o: { url: string }): Promise<void>;
  close(): Promise<void>;
  respond(o: { replyTo: string; message: string }): Promise<void>;
  setOverlayVisible(o: { visible: boolean }): Promise<void>;
  keystoreChanged(o: { origin: string }): Promise<void>;
  clearSiteData(): Promise<void>;
  addListener(event: "providerRequest", cb: (e: ProviderRequestEvent) => void): Promise<{ remove: () => Promise<void> }>;
}

const plugin = registerPlugin<DappPlugin>("HualletDapp");

let wired = false;
let lastOrigin = "";

/** The same rule the extension applies to a provider port's sender. */
function isProviderOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname));
  } catch {
    return false;
  }
}

/**
 * Wire the in-app dApp browser (Android) to the wallet core: every provider
 * request from the browsed page is answered by core.handleProvider, with the
 * page's real origin stamped natively. A no-op where the plugin is absent
 * (extension, web), since those builds never open the native browser.
 */
export function setupDappBridge(core: WalletCore): void {
  if (wired) return;
  wired = true;

  void plugin.addListener("providerRequest", async (e) => {
    if (!isProviderOrigin(e.origin)) {
      await plugin.respond({ replyTo: e.replyTo, message: JSON.stringify({ id: safeId(e.message), ok: false, error: "This page can't use the wallet" }) }).catch(() => {});
      return;
    }
    lastOrigin = e.origin;
    let reply: string;
    try {
      const req = JSON.parse(e.message) as { id: string; method: string; params?: unknown[] };
      const result = await core.handleProvider(e.origin, req.method, req.params ?? []);
      reply = JSON.stringify({ id: req.id, ok: true, result: result ?? null });
    } catch (err) {
      const id = safeId(e.message);
      reply = JSON.stringify({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    await plugin.respond({ replyTo: e.replyTo, message: reply }).catch(() => {});
  });

  // Keep the overlay out of the way while an approval screen shows in the main
  // app WebView, and show it again otherwise. Driven purely by the route hash,
  // so it is robust to Approve/Reject, request expiry and the hardware back
  // button alike.
  const syncOverlay = () => {
    const onApproval = location.hash.startsWith("#/approve/");
    void plugin.setOverlayVisible({ visible: !onApproval }).catch(() => {});
  };
  window.addEventListener("hashchange", syncOverlay);
}

function safeId(message: string): string {
  try {
    return String((JSON.parse(message) as { id?: string }).id ?? "");
  } catch {
    return "";
  }
}

/** Controls for the native dApp browser. Safe to call anywhere; resolves to a
 * no-op where the plugin is absent. */
export const dappBrowser = {
  open: (url: string) => plugin.open({ url }).catch(() => {}),
  close: () => plugin.close().catch(() => {}),
  clearSiteData: () => plugin.clearSiteData().catch(() => {}),
};

/** Keystore events tell a page when the wallet unlocks or changes account: connected sites only. */
export async function notifyKeystoreChange(core: WalletCore): Promise<void> {
  if (lastOrigin && (await core.mayReceiveKeystoreEvents(lastOrigin))) {
    await plugin.keystoreChanged({ origin: lastOrigin }).catch(() => {});
  }
}
