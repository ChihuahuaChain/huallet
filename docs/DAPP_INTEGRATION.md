# Integrating Huallet in a dApp

The Huallet extension injects a single global: `window.huallet`. It is available on `https://` pages
(and `http://localhost` / `http://127.0.0.1` for development) from `document_start`.

## Detect

```ts
function getHuallet(): Promise<typeof window.huallet | undefined> {
  if (window.huallet) return Promise.resolve(window.huallet);
  return new Promise((resolve) => {
    window.addEventListener("huallet#initialized", () => resolve(window.huallet), { once: true });
    setTimeout(() => resolve(window.huallet), 1500);
  });
}
```

## Connect and sign with CosmJS

```ts
import { SigningStargateClient } from "@cosmjs/stargate";

const huallet = await getHuallet();
if (!huallet) throw new Error("Please install Huallet");

await huallet.enable("chihuahua-1");                       // asks the user to connect this site
const signer = await huallet.getOfflineSignerAuto("chihuahua-1"); // Amino-only for Ledger accounts
const [account] = await signer.getAccounts();

const client = await SigningStargateClient.connectWithSigner("https://rpc.chihuahua.wtf", signer);
await client.signAndBroadcast(account.address, msgs, "auto");
```

Always use `getOfflineSignerAuto`: Ledger accounts can only sign Amino transactions.

## API

| Method | Description |
|---|---|
| `enable(chainIds)` | Request access to one or more chains (opens an approval window the first time). |
| `disable(chainIds?)` | Revoke this site's access (all chains when omitted). |
| `getKey(chainId)` | `{ name, algo, pubKey, address, bech32Address, isNanoLedger }` of the active account. |
| `getOfflineSigner(chainId)` | CosmJS signer with `signDirect` and `signAmino`. |
| `getOfflineSignerOnlyAmino(chainId)` | CosmJS Amino signer. |
| `getOfflineSignerAuto(chainId)` | Direct signer, or Amino-only for Ledger accounts. |
| `signDirect(chainId, signer, signDoc, options?)` | Sign a protobuf SignDoc (not available for Ledger accounts). |
| `signAmino(chainId, signer, stdSignDoc, options?)` | Sign an Amino JSON document. |
| `signArbitrary(chainId, signer, data)` | ADR-36 off-chain signature (e.g. login). |
| `experimentalSuggestChain(chainInfo)` | Propose a chain the user hasn't added yet (standard Cosmos ChainInfo JSON). Rejects if a base denom has different `coinDecimals` in `currencies`, `feeCurrencies` or `stakeCurrency`. |
| `getChainInfosWithoutEndpoints()` | Chains known to the wallet. |

Every signature opens a Huallet review window; if the user closes it, the promise rejects with `Request rejected`.

## Fees

When the fee amount of a document is empty and its gas limit is not zero, Huallet sets the fee from the chain's
average gas price before the user reviews it. Always broadcast the `signed` document that comes back, not the one
you sent. This also applies when a fee granter is named, whose allowance then pays that fee. Huallet leaves the fee as
it is when the document names another fee payer, when a direct document has several signers, or when you ask it to:

```ts
await huallet.signAmino(chainId, signer, signDoc, { preferNoSetFee: true });   // one call
const offlineSigner = huallet.getOfflineSigner(chainId, { preferNoSetFee: true }); // one signer
huallet.defaultOptions = { sign: { preferNoSetFee: true } };                   // the whole page
```

Set `preferNoSetFee` when several people sign the same Amino document, such as the members of a multisig: Huallet can't
tell, and every signer must sign the same fee.

## Chains with Ethereum-style keys

On chains whose features include `eth-key-sign` or `eth-address-gen` (Injective, Dymension and others), direct, Amino and
`signArbitrary` signatures are made over the keccak256 hash of the sign bytes, and `pub_key.type` is
`os/PubKeyEthSecp256k1`. In the transaction, use the public key type URL of the chain, for example
`/injective.crypto.v1beta1.ethsecp256k1.PubKey`. Ledger accounts are not available on these chains.

## Events

```ts
window.addEventListener("huallet_keystorechange", () => {
  // The user unlocked the wallet, or switched or edited accounts: re-read the key.
});
```

Locking the wallet, by hand or by its timer, does not fire the event. The next call that needs the key asks the user to
unlock.

## Supporting several wallets

If your dApp already supports other Cosmos wallets that expose the same methods, add Huallet as one more option:

```ts
const provider = window.huallet ?? /* your existing wallet provider */ undefined;
```
