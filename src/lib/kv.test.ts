import { afterEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

type Changes = Record<string, { newValue?: unknown }>;

/** One browser storage area, shared by every context of the extension. */
function fakeExtension() {
  const data: Record<string, unknown> = {};
  const listeners: ((changes: Changes, area: string) => void)[] = [];
  return {
    runtime: { id: "test" },
    storage: {
      local: {
        get: async (name: string) => ({ [name]: data[name] }),
        set: async (items: Record<string, unknown>) => {
          Object.assign(data, items);
          const changes = Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { newValue: v }]));
          setTimeout(() => listeners.forEach((l) => l(changes, "local")));
        },
        remove: async () => {},
      },
      onChanged: { addListener: (l: (changes: Changes, area: string) => void) => listeners.push(l) },
    },
  };
}

/** A wallet page: its own module state and its own copy of the store. */
async function page(rehydrate: () => void = () => {}) {
  vi.resetModules();
  const { appStateStorage, rehydrateOnStorageChange } = await import("./kv");
  const store = create<{ entries: string[]; add: (e: string) => void }>()(
    persist((set) => ({ entries: [], add: (e) => set((s) => ({ entries: [...s.entries, e] })) }), {
      name: "huallet:test",
      version: 1,
      storage: createJSONStorage(() => appStateStorage),
    }),
  );
  const original = store.persist.rehydrate;
  store.persist.rehydrate = () => {
    rehydrate();
    return original();
  };
  rehydrateOnStorageChange(store);
  return store;
}

const settle = async () => {
  await vi.waitFor(() => new Promise((r) => setTimeout(r, 5)));
};

afterEach(() => vi.unstubAllGlobals());

describe("rehydrateOnStorageChange", () => {
  it("keeps a second page from restoring data another page replaced", async () => {
    vi.stubGlobal("chrome", fakeExtension());
    const a = await page();
    const b = await page();
    await settle();
    a.getState().add("from a");
    await settle();
    expect(b.getState().entries).toEqual(["from a"]);
    b.getState().add("from b");
    await settle();
    expect(a.getState().entries).toEqual(["from a", "from b"]);
  });

  it("does not reload a page's own write", async () => {
    vi.stubGlobal("chrome", fakeExtension());
    const reloads = vi.fn();
    const a = await page(reloads);
    await settle();
    a.getState().add("mine");
    await settle();
    expect(reloads).not.toHaveBeenCalled();
  });

  it("does nothing outside the extension", async () => {
    const a = await page();
    await settle();
    a.getState().add("web");
    await settle();
    expect(a.getState().entries).toEqual(["web"]);
  });
});
