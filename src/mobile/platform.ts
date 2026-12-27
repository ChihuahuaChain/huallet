// The Android app runs the wallet core in the page itself. Persistent data
// goes to Capacitor Preferences (app-private storage); the unlocked session
// stays in memory, so it is gone whenever Android ends the process.

import { Preferences } from "@capacitor/preferences";
import { memoryKV, type KV } from "@/lib/kv";
import type { Platform } from "@/extension/background/core";
import type { UiRequest } from "@/extension/shared/protocol";

const PREFIX = "huallet:";

export const prefsAppStorage = {
  async getItem(name: string): Promise<string | null> {
    return (await Preferences.get({ key: name })).value;
  },
  async setItem(name: string, value: string): Promise<void> {
    await Preferences.set({ key: name, value });
  },
  async removeItem(name: string): Promise<void> {
    await Preferences.remove({ key: name });
  },
  async clear(): Promise<void> {
    await Preferences.clear();
  },
};

function prefsKV(): KV {
  return {
    async get<T>(k: string) {
      const v = await prefsAppStorage.getItem(PREFIX + k);
      return v === null ? undefined : (JSON.parse(v) as T);
    },
    async set(k, v) {
      await prefsAppStorage.setItem(PREFIX + k, JSON.stringify(v));
    },
    async remove(k) {
      await prefsAppStorage.removeItem(PREFIX + k);
    },
  };
}

/** A wallet reset also ends the old account's sessions on sites visited in the in-app browser. */
export function clearSitesOnReset(handleUi: (req: UiRequest) => Promise<unknown>, clearSiteData: () => Promise<void>) {
  return async (req: UiRequest): Promise<unknown> => {
    const result = await handleUi(req);
    if (req.type === "reset") void clearSiteData();
    return result;
  };
}

export function mobilePlatform(onKeystoreChange: () => void, onLock: () => void, onApprovalLeft: (handle: unknown) => void): Platform {
  let shown: { back: string; route: string } | undefined;
  // Leaving the approval route any other way, such as the back button, counts as not answering.
  window.addEventListener("hashchange", () => {
    if (!shown || location.hash === shown.route) return;
    const handle = shown;
    shown = undefined;
    onApprovalLeft(handle);
  });
  return {
    singleApprovalScreen: true,
    local: prefsKV(),
    session: memoryKV(),
    async readAppState(name) {
      return (await prefsAppStorage.getItem(name)) ?? undefined;
    },
    async writeAppState(name, value) {
      await prefsAppStorage.setItem(name, value);
    },
    async openApproval(id) {
      // The previous approval may still be on its way out when the next one opens.
      const current = location.hash;
      shown = { back: current && !current.startsWith("#/approve/") ? current : "#/", route: `#/approve/${id}` };
      location.hash = shown.route;
      return shown;
    },
    closeApproval(handle) {
      if (shown === handle) shown = undefined;
      // Replaced, so going back later can't land on an approval that is already over.
      location.replace((handle as { back: string }).back);
    },
    broadcastKeystoreChange() {
      onKeystoreChange();
    },
    walletLocked() {
      onLock();
    },
  };
}
