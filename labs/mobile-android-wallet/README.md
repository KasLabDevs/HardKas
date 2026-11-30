# HardKAS Pocket — Android Builder Lab

Android wallet reference application powered by `@hardkas/sdk/mobile` (`@hardkas/core/portable`) without Node builtins, `Buffer`, or local `kaspa-wasm`.

## Architecture
- **Web Runtime (`web/`)**: TypeScript UI bundled cleanly for Android WebView (`chrome115`/`es2022`), featuring pure-JS CashAddr derivation (Schnorr and ECDSA `0xab`), pure-TS ISO-18004 SVG QR codes, `MobileKaspaRpcClient` over WebSocket wRPC, pure-JS `v0` transaction planning/signing, Backend ↔ Mobile PSKT inspection & co-signing (`PortablePsktAdapter`), and an interactive on-device cryptographic diagnostics suite.
- **Native Android Shell (`android/`)**: `MainActivity.java` hosts the WebView over an HTTPS asset origin (`https://appassets.androidplatform.net/`), enforces `network_security_config.xml` (TLS everywhere except local loopback/emulator `127.0.0.1` / `10.0.2.2`), registers deep links (`kaspatest:`, `kaspasim:`, `kaspadev:`, `hardkas:`), and encrypts stored key material using `AndroidKeyStore` AES-256-GCM (`window.KaspaAndroid`).

## Commands
```bash
pnpm --filter @hardkas/example-mobile-android-wallet build:web
pnpm --filter @hardkas/example-mobile-android-wallet build:apk
pnpm --filter @hardkas/example-mobile-android-wallet test
```

## Connecting Android Emulator to Local Simnet
```bash
adb reverse tcp:18210 tcp:18210
adb install -r labs/mobile-android-wallet/dist/hardkas-pocket-wallet-debug.apk
adb shell am start -n io.hardkas.wallet/.MainActivity
```
The built-in `Simnet USB/ADB` (`ws://127.0.0.1:18210`), `Simnet Emu Host` (`ws://10.0.2.2:18210`), and `Testnet-10` (`wss://vector-10.kaspa.green/kaspa/testnet-10/wrpc/json`) presets are ready immediately inside the app.
