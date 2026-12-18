// Runs against a local Cosmos SDK >= 0.55 node only when PQ_DEVNET_RPC and PQ_DEVNET_REST are set:
//   PQ_DEVNET_RPC=http://localhost:26657 PQ_DEVNET_REST=http://localhost:1317 npx vitest run mldsa65.devnet
// The account at m/44'/118'/0'/0/0 of the "abandon … about" phrase must hold some of the fee denom.
import { describe, expect, it } from "vitest";
import { bech32ConfigFromPrefix, type ChainInfo } from "../chains/types";
import { DirectMlDsa65Wallet } from "../crypto/mldsa65";
import { computeFee, feeCurrencyOf, msg, signAndBroadcast, simulate } from "./tx";

const rpc = process.env.PQ_DEVNET_RPC;
const rest = process.env.PQ_DEVNET_REST;
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe.skipIf(!rpc || !rest)("ML-DSA-65 account on a live node", () => {
  it("estimates gas, signs and broadcasts a transfer", async () => {
    const denom = process.env.PQ_DEVNET_DENOM ?? "stake";
    const prefix = process.env.PQ_DEVNET_PREFIX ?? "cosmos";
    const status = (await (await fetch(`${rpc}/status`)).json()) as { result: { node_info: { network: string } } };
    const currency = { coinDenom: denom.toUpperCase(), coinMinimalDenom: denom, coinDecimals: 6, gasPriceStep: { low: 0.01, average: 0.02, high: 0.03 } };
    const chain: ChainInfo = {
      chainId: status.result.node_info.network,
      chainName: "Devnet",
      rpc: rpc!,
      rest: rest!,
      bip44: { coinType: 118 },
      bech32Config: bech32ConfigFromPrefix(prefix),
      currencies: [currency],
      feeCurrencies: [currency],
      stakeCurrency: currency,
    };
    const signer = await DirectMlDsa65Wallet.fromMnemonic(ABANDON, { prefix, hdPath: "m/44'/118'/0'/0/0" });
    const [{ address }] = await signer.getAccounts();
    const msgs = [msg.send(address, address, denom, 1n)];

    const sim = await simulate(chain, signer, msgs, "huallet pq");
    console.log("simulated gas", sim);
    const res = await signAndBroadcast(chain, signer, msgs, computeFee(feeCurrencyOf(chain), "average", sim.gasLimit), "huallet pq");
    console.log("broadcast", res);
    expect(res.code).toBe(0);
    // The estimate has to be close to what the chain charged, large signature included.
    expect(res.gasUsed).toBeLessThanOrEqual(sim.gasLimit);
    expect(res.gasUsed).toBeGreaterThan(sim.gasUsed * 0.9);
  }, 60_000);
});
