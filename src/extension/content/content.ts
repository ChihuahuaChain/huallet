import { extApi } from "@/lib/kv";
import { CONTENT_SOURCE, KEYSTORE_EVENT_CHECK, PAGE_SOURCE, PROVIDER_PORT, type ProviderRequest } from "../shared/protocol";

const api = extApi()!;
let port: chrome.runtime.Port | null = null;
const inFlight = new Set<string>();

function answer(m: { id: string; ok: boolean; result?: unknown; error?: string }) {
  inFlight.delete(m.id);
  window.postMessage({ source: CONTENT_SOURCE, id: m.id, ok: m.ok, result: m.result, error: m.error }, window.location.origin);
}

const CONNECTION_LOST = "The wallet connection was interrupted. Please try again.";

// The extension context dies when the extension is reloaded/updated while a page
// stays open; touching chrome.runtime then throws "Extension context invalidated".
// Fail quietly until the page reloads with a fresh content script.
function contextAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

function getPort(): chrome.runtime.Port | null {
  if (port) return port;
  if (!contextAlive()) return null;
  try {
    const p = api.runtime.connect({ name: PROVIDER_PORT });
    p.onMessage.addListener(answer);
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      // Whatever was asked is gone with the worker: don't leave the page waiting forever.
      for (const id of [...inFlight]) answer({ id, ok: false, error: CONNECTION_LOST });
    });
    port = p;
    return p;
  } catch {
    port = null;
    return null;
  }
}

function forward(req: { id: string; method: string; params: unknown }): void {
  const fail = () => answer({ id: req.id, ok: false, error: CONNECTION_LOST });
  const p = getPort();
  if (!p) return fail();
  inFlight.add(req.id);
  try {
    p.postMessage(req);
  } catch {
    // Port went away mid-flight; try a fresh one, then give up.
    port = null;
    try {
      const again = getPort();
      if (!again) return fail();
      again.postMessage(req);
    } catch {
      fail();
    }
  }
}

window.addEventListener("message", (e: MessageEvent<ProviderRequest>) => {
  if (e.source !== window || e.origin !== window.location.origin) return;
  const d = e.data;
  if (!d || d.source !== PAGE_SOURCE || typeof d.id !== "string" || typeof d.method !== "string") return;
  forward({ id: d.id, method: d.method, params: d.params });
});

try {
  api.runtime.onMessage.addListener((m: { type?: string }) => {
    if (m?.type !== "keystorechange") return;
    // Every tab gets the wake-up; only a connected site may learn that the wallet changed.
    void api.runtime.sendMessage({ type: KEYSTORE_EVENT_CHECK }).then(
      (allowed: boolean) => {
        if (allowed) window.postMessage({ source: CONTENT_SOURCE, event: "keystorechange" }, window.location.origin);
      },
      () => {},
    );
  });
} catch {
  /* context already gone */
}
