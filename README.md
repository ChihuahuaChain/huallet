<p align="center">
  <img src="docs/images/hero.webp" width="100%" alt="Huallet. Small dog. Serious wallet. The self-custodial wallet of Chihuahua Chain and the whole Cosmos, in your browser and on your phone.">
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/huallet/fjknmpfabobcbpmcklpoefjpdpmpnhmo"><img src="docs/images/get-chrome.webp" height="44" alt="Get Huallet for Chrome"></a>
  <a href="https://addons.mozilla.org/firefox/addon/huallet/"><img src="docs/images/get-firefox.webp" height="44" alt="Get Huallet for Firefox"></a>
  <a href="https://github.com/ChihuahuaChain/huallet/releases/latest"><img src="docs/images/get-android.webp" height="44" alt="Download the Android APK"></a>
  <a href="https://chihuahua.wtf/fdroid/repo?fingerprint=284E1A73DDA517FC7406F780B612CB5D22F2768A60FEDEB054FDD4BF243D7695"><img src="docs/images/get-fdroid.webp" height="44" alt="Add the F-Droid repository"></a>
</p>

<p align="center">
  Brave and Edge install from the Chrome Web Store. Android also updates through
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/ChihuahuaChain/huallet">Obtainium</a>.
</p>

<br>

<p align="center">
  <img src="docs/images/phone-home.webp" width="23%" alt="Home: total balance, quick actions and assets">
  <img src="docs/images/phone-send.webp" width="23%" alt="Send: recipient, token and amount on one screen">
  <img src="docs/images/phone-receive.webp" width="23%" alt="Receive: QR code, name and address">
  <img src="docs/images/phone-stake.webp" width="23%" alt="Stake: total staked and rewards by chain">
</p>

## What it does

**Hold, send and receive.** Native, IBC, tokenfactory and CW20 tokens in one list. Send to an address or to a [Dogtags](https://tags.chihuahua.wtf) name, scan a QR code, or tap two phones over NFC.

**Stake.** Delegate, move, claim and restake on every chain from the same screen, with an optional auto-restake where validators offer it.

**Swap.** Trade on Chihuahua's on-chain pools, or on Osmosis with the best route from its router.

**Vote and bridge.** Follow proposals and vote on them. IBC transfers verify the channel on-chain before you send.

**Use any Cosmos chain.** Chihuahua, Cosmos Hub, Osmosis, Juno and Celestia are built in, and the chain registry adds the rest.

**Follow your device.** Light and dark themes, nine languages, and the same wallet in the popup, the side panel, a full tab and on Android.

<p align="center">
  <img src="docs/images/desktop.webp" width="100%" alt="Huallet in a full browser tab, half in the light theme and half in the dark one">
</p>

## Your keys stay yours

- Secrets are encrypted on your device with AES-256-GCM. The key comes from your password through PBKDF2-SHA256, 600,000 iterations.
- Every transaction and every site request opens a review with the messages, the fee and the raw data before you sign.
- Ledger works with the Cosmos app: over USB in Chromium browsers, over Bluetooth or USB on Android.
- On Android, biometric unlock is backed by the Android Keystore, screenshots are blocked and wallet data stays out of cloud backups.
- No accounts, no analytics, no trackers. [PRIVACY.md](PRIVACY.md) explains what the wallet stores and what it connects to.
- Ready for post-quantum accounts (ML-DSA-65), offered once the network supports them.

Nobody can recover your keys for you. Keep your recovery phrase offline, and never type it into a website.

## Check what you download

Every [release](https://github.com/ChihuahuaChain/huallet/releases/latest) carries a `SHA256SUMS` file. With the packages in the same folder:

```bash
sha256sum --ignore-missing -c SHA256SUMS-*
```

The Android app is signed with this certificate:

```text
SHA-256  a16c15eaf77573342454c9a75b02a21a16bca917e4db44db2d57eaf2fc881a70
```

## Connect your dApp

Huallet injects `window.huallet`, which speaks the API Cosmos dApps already use.

```ts
import { SigningStargateClient } from "@cosmjs/stargate";

await window.huallet.enable("chihuahua-1");
const signer = await window.huallet.getOfflineSignerAuto("chihuahua-1");
const client = await SigningStargateClient.connectWithSigner("https://rpc.chihuahua.wtf", signer);
```

The [integration guide](docs/DAPP_INTEGRATION.md) covers detection, events, message signing and adding chains.

## Build it yourself

You need Node.js 22 and npm.

```bash
npm ci
npm run build:ext     # Chrome and Firefox, in dist-extension/ and release/
npm test              # unit tests
npm run test:e2e      # the extension in a real Chrome
```

To try the extension, open `chrome://extensions`, turn on developer mode and load `dist-extension/chrome`.

The Android app also needs a JDK and the Android SDK:

```bash
npm run build:mobile
cd android && ./gradlew assembleDebug
```

## License

The code is [Apache-2.0](LICENSE). The Chihuahua and Huallet names and logos are not part of the license: see [TRADEMARKS.md](TRADEMARKS.md) before publishing a fork.

<p align="center">
  <a href="https://chihuahua.wtf">chihuahua.wtf</a>
</p>
