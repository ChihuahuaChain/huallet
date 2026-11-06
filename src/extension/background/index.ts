import { extApi, extensionKV } from "@/lib/kv";
import { KEYSTORE_EVENT_CHECK, PROVIDER_PORT, type Envelope, type UiRequest } from "../shared/protocol";
import { createWalletCore, type Requester } from "./core";

const api = extApi()!;

// Only extension pages and this worker use storage: content scripts talk to the worker instead.
for (const area of [api.storage.local, api.storage.session]) {
  try {
    void (area as { setAccessLevel?: (o: { accessLevel: string }) => Promise<void> }).setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => {});
  } catch {
    // Not supported on this storage area in this browser.
  }
}

const core = createWalletCore({
  local: extensionKV("local"),
  session: extensionKV("session"),
  async readAppState(name) {
    const r = await api.storage.local.get(name);
    return r[name] as string | undefined;
  },
  async writeAppState(name, value) {
    await api.storage.local.set({ [name]: value });
  },
  async openApproval(id) {
    // Firefox for Android has no windows API, and a request nobody can review must fail.
    if (!api.windows) throw new Error("This browser can't show approval windows");
    const url = api.runtime.getURL(`popup.html?view=approval#/approve/${id}`);
    const win = await api.windows.create({ url, type: "popup", width: 400, height: 660, focused: true });
    return win?.id;
  },
  closeApproval(windowId) {
    api.windows?.remove(windowId as number).catch(() => {});
  },
  async broadcastKeystoreChange() {
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      if (tab.id !== undefined) api.tabs.sendMessage(tab.id, { type: "keystorechange" }).catch(() => {});
    }
  },
});

// Creating an alarm again restarts its period, so a worker restarted often enough would never see it fire.
void api.alarms.get("autolock").then((existing) => {
  if (!existing) void api.alarms.create("autolock", { periodInMinutes: 1 });
});
api.alarms.onAlarm.addListener((a) => {
  if (a.name === "autolock") void core.checkAutoLock();
});

// Side panel (Chrome/Edge only — Firefox has no chrome.sidePanel). Mirrors the
// user's General → "Side panel" setting: when on, clicking the toolbar icon
// docks the wallet as a side panel instead of a transient popup.
// Default on. The approval prompt stays a focused popup window regardless.
const SETTINGS_KEY = "huallet:settings";
const sidePanel = (api as unknown as { sidePanel?: typeof chrome.sidePanel }).sidePanel;

async function applySidePanel(enabled: boolean) {
  if (!sidePanel) return;
  try {
    if (enabled) {
      await sidePanel.setOptions({ path: "popup.html?view=sidepanel", enabled: true });
      await sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      await api.action.setPopup({ popup: "" });
    } else {
      await api.action.setPopup({ popup: "popup.html?view=popup" });
      await sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
      await sidePanel.setOptions({ enabled: false });
    }
  } catch {
    // Leave the toolbar action at whatever the manifest default is.
  }
}

async function sidePanelPref(): Promise<boolean> {
  try {
    const raw = (await api.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
    if (typeof raw === "string") {
      const v = (JSON.parse(raw) as { state?: { sidePanel?: unknown } }).state?.sidePanel;
      if (typeof v === "boolean") return v;
    }
  } catch {
    // No stored preference yet — fall back to the store's default.
  }
  return true;
}

const refreshSidePanel = () => void sidePanelPref().then(applySidePanel);
refreshSidePanel();
api.runtime.onInstalled.addListener(refreshSidePanel);
api.runtime.onStartup.addListener(refreshSidePanel);
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[SETTINGS_KEY]) refreshSidePanel();
});

api.windows?.onRemoved.addListener((windowId) => core.approvalClosed(windowId));

api.runtime.onConnect.addListener((port) => {
  if (port.name !== PROVIDER_PORT) return;
  const sender = port.sender;
  const url = sender?.origin ?? sender?.url;
  let origin: string;
  try {
    const u = new URL(url ?? "");
    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) {
      port.disconnect();
      return;
    }
    origin = u.origin;
  } catch {
    port.disconnect();
    return;
  }
  const requester: Requester = {};
  port.onDisconnect.addListener(() => core.requesterGone(requester));
  port.onMessage.addListener(async (m: { id: string; method: string; params: unknown[] }) => {
    try {
      const result = await core.handleProvider(origin, m.method, Array.isArray(m.params) ? m.params : [], requester);
      if (!requester.gone) port.postMessage({ id: m.id, ok: true, result });
    } catch (e) {
      if (!requester.gone) port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
});

/** The sender's origin when it is a page the provider runs on, the same check its port goes through. */
function providerOrigin(sender: chrome.runtime.MessageSender): string | undefined {
  try {
    const u = new URL(sender.origin ?? sender.url ?? "");
    if (u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return u.origin;
  } catch {
    // Not a page URL.
  }
  return undefined;
}

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === api.runtime.id && !!sender.url?.startsWith(api.runtime.getURL(""));
}

api.runtime.onMessage.addListener((req: UiRequest | { type: typeof KEYSTORE_EVENT_CHECK }, sender, sendResponse) => {
  if (req?.type === KEYSTORE_EVENT_CHECK) {
    const origin = providerOrigin(sender);
    if (!origin) return false;
    core.mayReceiveKeystoreEvents(origin).then(sendResponse, () => sendResponse(false));
    return true;
  }
  if (!isExtensionPage(sender) || typeof req?.type !== "string") return false;
  core.handleUi(req as UiRequest).then(
    (result) => sendResponse({ ok: true, result } satisfies Envelope<unknown>),
    (e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e), code: core.errorCode(e) } satisfies Envelope<unknown>),
  );
  return true;
});

api.runtime.onConnect.addListener((port) => {
  if (port.name !== "huallet-approval") return;
  port.onMessage.addListener(() => {});
});
