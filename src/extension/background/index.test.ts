import { afterEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_PORT } from "../shared/protocol";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const event = () => ({ addListener: vi.fn() });

function storageArea(setAccessLevel?: unknown) {
  const data = new Map<string, unknown>();
  return {
    setAccessLevel,
    async get(key: string) {
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(key: string) {
      data.delete(key);
    },
  };
}

/** Starts the background script against a stand-in browser API. */
async function start(opts: { windows?: boolean; localAccessLevel?: unknown; sessionAccessLevel?: unknown } = {}) {
  const onConnect = event();
  const onMessage = event();
  const onRemoved = event();
  const created: unknown[] = [];
  const removed: unknown[] = [];
  const api = {
    runtime: { id: "ext", getURL: (p: string) => `ext://id/${p}`, onInstalled: event(), onStartup: event(), onConnect, onMessage },
    storage: { local: storageArea(opts.localAccessLevel), session: storageArea(opts.sessionAccessLevel), onChanged: event() },
    alarms: { get: async () => ({}), create: vi.fn(), onAlarm: event() },
    action: {},
    tabs: { query: async () => [] },
    windows:
      opts.windows === false
        ? undefined
        : {
            onRemoved,
            async create(o: unknown) {
              created.push(o);
              return { id: created.length };
            },
            async remove(id: unknown) {
              removed.push(id);
            },
          },
  };
  vi.stubGlobal("chrome", api);
  vi.resetModules();
  await import("./index");

  const ui = (req: unknown) =>
    new Promise<{ ok: boolean; error?: string }>((resolve) => {
      onMessage.addListener.mock.calls[0][0](req, { id: "ext", url: "ext://id/popup.html" }, resolve);
    });
  /** Connects a page as the content script does; `send` resolves with the reply posted to it. */
  const connect = (origin: string) => {
    const message = event();
    const disconnect = event();
    const replies: Array<{ id: string; ok: boolean; error?: string }> = [];
    const port = { name: PROVIDER_PORT, sender: { origin }, onMessage: message, onDisconnect: disconnect, disconnect: vi.fn(), postMessage: (m: (typeof replies)[0]) => replies.push(m) };
    for (const [listener] of onConnect.addListener.mock.calls) listener(port);
    return {
      replies,
      send: (id: string, method: string, params: unknown[]) => message.addListener.mock.calls[0]?.[0]({ id, method, params }),
      close: () => disconnect.addListener.mock.calls[0][0](),
      port,
    };
  };
  await ui({ type: "create", password: "password-123", key: { name: "Test", type: "mnemonic", secret: ABANDON } });
  return { api, connect, created, removed, onRemoved };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("background script", () => {
  it("restricts both storage areas to trusted contexts", async () => {
    const local = vi.fn(async () => {});
    const session = vi.fn(async () => {});
    await start({ localAccessLevel: local, sessionAccessLevel: session });
    expect(local).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    expect(session).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it("starts where the access level is missing or refused", async () => {
    const { connect } = await start({
      sessionAccessLevel: () => {
        throw new Error("unsupported");
      },
    });
    expect(connect("https://dapp.example").port.disconnect).not.toHaveBeenCalled();
  });

  it("starts without the windows API, and requests then fail instead of waiting", async () => {
    const { connect } = await start({ windows: false });
    const page = connect("https://dapp.example");
    page.send("1", "enable", ["chihuahua-1"]);
    await settle();
    expect(page.replies).toEqual([{ id: "1", ok: false, error: "This browser can't show approval windows" }]);
  });

  it("closes the approval window when the page that asked goes away", async () => {
    const { connect, created, removed } = await start();
    const page = connect("https://dapp.example");
    page.send("1", "enable", ["chihuahua-1"]);
    await settle();
    expect(created).toHaveLength(1);
    page.close();
    await settle();
    expect(removed).toEqual([1]);
    expect(page.replies).toEqual([]);
  });
});
