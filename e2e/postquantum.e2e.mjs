// Post-quantum account end to end, against a local Cosmos SDK >= 0.55 node:
//   npm run build:ext && PQ_DEVNET_RPC=http://localhost:26657 PQ_DEVNET_REST=http://localhost:1317 node e2e/postquantum.e2e.mjs
// The ML-DSA-65 account at m/44'/118'/0'/0/1 of the "abandon … about" phrase must hold some "stake".
// PQ_DEVNET_DENOM, PQ_DEVNET_PREFIX and PQ_DEVNET_GAS_PRICE adapt it to a node with another denom, address prefix or
// minimum gas price.
import { fromBech32, toBech32 } from "@cosmjs/encoding";
import puppeteer from "puppeteer-core";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, "dist-extension", "chrome");
const OUT = join(ROOT, "e2e", "screenshots");
mkdirSync(OUT, { recursive: true });
const RPC = process.env.PQ_DEVNET_RPC ?? "http://localhost:26657";
const REST = process.env.PQ_DEVNET_REST ?? "http://localhost:1317";
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PREFIX = process.env.PQ_DEVNET_PREFIX ?? "cosmos";
const DENOM = process.env.PQ_DEVNET_DENOM ?? "stake";
const GAS_PRICE = Number(process.env.PQ_DEVNET_GAS_PRICE ?? 0.01);
const onDevnet = (address) => toBech32(PREFIX, fromBech32(address).data);
const PQ_ADDRESS = onDevnet("cosmos162r3n9azcczk2w4kqujnfjswdfq30qxt5jmdc5"); // address index 1
const CLASSIC_ADDRESS = onDevnet("cosmos19rl4cm2hmr8afy4kldpxz3fka4jguq0auqdal4");
const PASSWORD = "Test-Huahua-2026!";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("•", ...a);

const chainId = (await (await fetch(`${RPC}/status`)).json()).result.node_info.network;
const stake = { coinDenom: "STAKE", coinMinimalDenom: DENOM, coinDecimals: 6 };
const devnet = {
  chainId,
  chainName: "PQ Devnet",
  rpc: RPC,
  rest: REST,
  bip44: { coinType: 118 },
  bech32Config: Object.fromEntries(
    [["bech32PrefixAccAddr", ""], ["bech32PrefixAccPub", "pub"], ["bech32PrefixValAddr", "valoper"], ["bech32PrefixValPub", "valoperpub"], ["bech32PrefixConsAddr", "valcons"], ["bech32PrefixConsPub", "valconspub"]].map(([k, s]) => [k, PREFIX + s]),
  ),
  currencies: [stake],
  feeCurrencies: [{ ...stake, gasPriceStep: { low: GAS_PRICE, average: GAS_PRICE * 2, high: GAS_PRICE * 3 } }],
  stakeCurrency: stake,
  features: ["ml-dsa-65"], // ignored on purpose: support has to be detected
  isTestnet: true,
};

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: true,
  pipe: true,
  enableExtensions: [EXT],
  userDataDir: mkdtempSync(join(tmpdir(), "huallet-pq-")),
  args: ["--no-first-run", "--no-default-browser-check"],
});
let tab;
try {
  const sw = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15000, polling: 500 });
  const extId = new URL(sw.url()).host;
  tab = await browser.newPage();
  tab.on("pageerror", (e) => console.log("  [page error]", e.message));
  await tab.setViewport({ width: 1280, height: 900 });
  const open = async (hash) => {
    await tab.goto(`chrome-extension://${extId}/popup.html#${hash}`);
    await tab.reload();
  };
  const text = () => tab.evaluate(() => document.body.innerText);
  const waitText = (s, ms = 20000) => tab.waitForFunction((x) => document.body.innerText.includes(x), { timeout: ms, polling: 300 }, s);
  const click = async (label) => {
    const ok = await tab.evaluate((l) => {
      const el = [...document.querySelectorAll("button,a,[role=button]")].find((e) => e.innerText.trim().startsWith(l) && !e.disabled);
      el?.click();
      return !!el;
    }, label);
    if (!ok) throw new Error(`No button "${label}". Page: ${(await text()).slice(0, 500)}`);
    await sleep(500);
  };

  await tab.goto(`chrome-extension://${extId}/popup.html`);
  await waitText("Create a new wallet");
  const created = await tab.evaluate((m, p) => chrome.runtime.sendMessage({ type: "create", password: p, key: { name: "Classic", type: "mnemonic", secret: m, backedUp: true } }), ABANDON, PASSWORD);
  if (!created.ok) throw new Error("create failed: " + created.error);

  // While Chihuahua does not accept them there is no trace of post-quantum accounts, even with a chain that does.
  const enable = (ids) => tab.evaluate(async (chain, ids) => {
    const raw = (await chrome.storage.local.get("huallet:chains"))["huallet:chains"];
    const st = raw ? JSON.parse(raw) : { state: {}, version: 1 };
    st.state.customChains = [chain];
    st.state.enabledChainIds = ids;
    st.state.selectedChainId = ids.at(-1);
    await chrome.storage.local.set({ "huallet:chains": JSON.stringify(st) });
  }, devnet, ids);
  const chihuahuaAccepts = (ok) => tab.evaluate(async (ok) => {
    const key = "huallet:ml-dsa-65-support";
    const cache = (await chrome.storage.local.get(key))[key] ?? {};
    cache["chihuahua-1|https://api.chihuahua.wtf"] = { ok, at: Date.now() };
    await chrome.storage.local.set({ [key]: cache });
  }, ok);
  await enable(["chihuahua-1", "cosmoshub-4", "osmosis-1", chainId]);
  await chihuahuaAccepts(false);
  await open("/accounts/add");
  await waitText("Import a wallet");
  await sleep(3000);
  if (/post-quantum/i.test(await text())) throw new Error("Offered before Chihuahua accepts it");
  await click("Import a wallet");
  if (/post-quantum/i.test(await text())) throw new Error("The classic import mentions an option that is not offered");
  log("not offered while Chihuahua does not accept ML-DSA-65, whatever other chains do");

  // Chihuahua accepts them but no enabled chain does: an account can be restored but not created.
  await enable(["cosmoshub-4", "osmosis-1"]);
  await chihuahuaAccepts(true);
  await open("/accounts/add");
  await waitText("Post-quantum account");
  await click("Post-quantum account");
  await waitText("No enabled chain accepts post-quantum accounts right now");
  await tab.screenshot({ path: join(OUT, "pq-0-no-chain.png") });
  const without = await text();
  if (without.includes("Create a new recovery phrase")) throw new Error("A new account is offered without a supporting chain");
  if (!without.includes("Use a recovery phrase I already have")) throw new Error("Restoring is not offered without a supporting chain");
  log("without a chain that accepts ML-DSA-65: restoring only, and why");

  await open("/accounts/add");
  await waitText("Import a wallet");
  await click("Import a wallet");
  await waitText('go back and choose "Post-quantum account"');
  log("the classic import points to the post-quantum one");

  await enable(["cosmoshub-4", "osmosis-1", chainId]);
  await open("/accounts/add");
  await waitText("Post-quantum account");
  await click("Post-quantum account");
  await waitText("Available on: PQ Devnet");
  await waitText("Create a new recovery phrase");
  log("offered in full once the devnet is enabled");
  await tab.screenshot({ path: join(OUT, "pq-1-intro.png") });
  const intro = await text();
  if (/Available on:.*(Cosmos Hub|Chihuahua|Osmosis)/.test(intro)) throw new Error("A chain without ML-DSA-65 is listed as available");
  if (!intro.includes("No Ledger can hold a post-quantum account")) throw new Error("Nothing about Ledger");
  if (!intro.includes("Recommended: a phrase that was never used before")) throw new Error("A new phrase is not recommended");
  const importPhrase = async (index) => {
    await click("Use a recovery phrase I already have");
    await tab.type("textarea", ABANDON);
    const page = await text();
    if (page.includes("Private key")) throw new Error("Private key import offered for a post-quantum account");
    if (!page.includes("Only for a phrase and path never used by a classic account")) throw new Error("No warning about reusing a phrase");
    if (index !== undefined) {
      await click("Advanced");
      await tab.$eval('input[aria-label="index"]', (el) => el.select());
      await tab.type('input[aria-label="index"]', String(index));
    }
    if (!(await tab.$eval("form button[type=submit]", (b) => b.disabled))) throw new Error("Continue is enabled before the warning is acknowledged");
    await tab.click("form input[type=checkbox]");
    await click("Continue");
    await waitText("Name your account");
    await tab.$eval("form input", (el) => el.select());
    await tab.type("form input", "Quantum");
    await tab.evaluate(() => document.querySelector("form button[type=submit]").click());
  };

  // Same phrase and path as the classic account: its key would be the seed of this one.
  await importPhrase();
  await waitText('already used by the classic account "Classic"');
  await tab.screenshot({ path: join(OUT, "pq-1b-refused.png") });
  const keysAfterRefusal = (await tab.evaluate(() => chrome.runtime.sendMessage({ type: "status" }))).result.keys.length;
  if (keysAfterRefusal !== 1) throw new Error("An account was added despite the refusal");
  log("same phrase and path as a classic account: refused");

  await open("/accounts/add");
  await waitText("Post-quantum account");
  await click("Post-quantum account");
  await waitText("Available on: PQ Devnet");
  await importPhrase(1);
  await waitText("Total balance");
  await sleep(5000);
  await tab.screenshot({ path: join(OUT, "pq-2-dashboard.png") });
  const dash = await text();
  if (/Ledger/.test(dash)) throw new Error("The dashboard mentions Ledger for a post-quantum account");
  if (!/No address with this post-quantum account: Cosmos Hub, Osmosis/.test(dash)) throw new Error("Chains without ML-DSA-65 are not explained");
  log("dashboard:", dash.match(/STAKE\s+PQ Devnet\s+[\d.,]+/)?.[0].replace(/\s+/g, " "), "| other chains explained");

  const account = await tab.evaluate(async (chain) => {
    const st = await chrome.runtime.sendMessage({ type: "status" });
    const key = st.result.keys.find((k) => k.algo);
    const on = async (c) => chrome.runtime.sendMessage({ type: "getAccount", keyId: key.id, chain: c });
    const hub = { ...chain, chainId: "cosmoshub-4", chainName: "Cosmos Hub", rpc: "https://rpc.cosmos.directory/cosmoshub", rest: "https://rest.cosmos.directory/cosmoshub" };
    return { algo: key.algo, devnet: await on(chain), hub: await on(hub) };
  }, devnet);
  if (account.algo !== "ml_dsa_65" || account.devnet.result?.address !== PQ_ADDRESS) throw new Error("Unexpected account: " + JSON.stringify(account).slice(0, 300));
  if (account.hub.ok) throw new Error("A post-quantum address was derived for Cosmos Hub");
  log("address on the devnet:", account.devnet.result.address, "| on Cosmos Hub:", account.hub.error);

  await open("/settings/accounts");
  await waitText("Quantum");
  await tab.evaluate(() => [...document.querySelectorAll('button[aria-label="Reveal secret"]')].at(-1).click());
  await tab.waitForSelector("[role=dialog] input[type=password]", { timeout: 15000 });
  await tab.type("[role=dialog] input[type=password]", PASSWORD);
  await tab.evaluate(() => document.querySelector("[role=dialog] button[type=submit]").click());
  await waitText("This phrase belongs to a post-quantum account");
  await tab.screenshot({ path: join(OUT, "pq-2b-reveal.png") });
  const pending = await tab.evaluate((m) => chrome.runtime.sendMessage({ type: "addKey", key: { name: "Pending", type: "mnemonic", secret: m, hdIndex: 2, algo: "ml_dsa_65", backedUp: false } }), ABANDON);
  await open(`/backup/${pending.result.id}`);
  await tab.waitForSelector("[role=dialog] input[type=password]", { timeout: 15000 });
  await tab.type("[role=dialog] input[type=password]", PASSWORD);
  await tab.evaluate(() => document.querySelector("[role=dialog] button[type=submit]").click());
  await waitText("This phrase belongs to a post-quantum account");
  await tab.evaluate(async (id, p) => {
    await chrome.runtime.sendMessage({ type: "removeKey", id, password: p });
    const { keys } = (await chrome.runtime.sendMessage({ type: "status" })).result;
    await chrome.runtime.sendMessage({ type: "selectKey", id: keys.find((k) => k.name === "Quantum").id });
  }, pending.result.id, PASSWORD);
  log("the reveal and backup screens name the kind of account");

  await open("/send");
  await tab.waitForSelector(`input[placeholder="${PREFIX}1…"]`, { timeout: 15000 });
  await sleep(3000);
  await tab.type(`input[placeholder="${PREFIX}1…"]`, CLASSIC_ADDRESS);
  await tab.type('input[inputmode="decimal"]', "1.5");
  await click("Continue");
  await tab.waitForFunction(() => /Gas limit/.test(document.querySelector("[role=dialog]")?.innerText ?? ""), { timeout: 60000, polling: 500 });
  await sleep(1000);
  await tab.screenshot({ path: join(OUT, "pq-3-review.png") });
  const review = await tab.evaluate(() => document.querySelector("[role=dialog]").innerText);
  log("review:", review.split("\n").filter((l) => /Gas limit|\d{3},\d{3}|would fail|Insufficient/.test(l)).join(" | "));
  await tab.evaluate(() => [...document.querySelectorAll("[role=dialog] button")].find((b) => /^Approve/.test(b.innerText.trim())).click());
  await tab.waitForFunction(() => /Transaction (confirmed|failed)/.test(document.querySelector("[role=dialog]")?.innerText ?? ""), { timeout: 60000, polling: 500 });
  await tab.screenshot({ path: join(OUT, "pq-4-result.png") });
  const done = await tab.evaluate(() => document.querySelector("[role=dialog]").innerText);
  if (!done.includes("Transaction confirmed")) throw new Error("Not confirmed: " + done.slice(0, 300));
  const hash = done.replace(/\s+/g, "").match(/[0-9A-F]{64}/)[0];
  const onChain = await (await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`)).json();
  const r = onChain.tx_response;
  log("tx", hash, "code", r.code, "gas", `${r.gas_used}/${r.gas_wanted}`, "key", onChain.tx.auth_info.signer_infos[0].public_key["@type"]);
  if (r.code !== 0) throw new Error("Transaction failed: " + r.raw_log);
  console.log("POST-QUANTUM E2E OK");
} catch (e) {
  console.error("POST-QUANTUM E2E FAILED:", e.message);
  if (tab) {
    await tab.screenshot({ path: join(OUT, "pq-failed.png") }).catch(() => {});
    console.error((await tab.evaluate(() => document.body.innerText).catch(() => "")).slice(0, 1200));
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
