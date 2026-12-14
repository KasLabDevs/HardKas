---
channel: simnet-testnet
sources:
  - README.md
  - docs/start/build-on-simnet.md
  - docs/start/simnet-node.md
  - docs/start/testnet-10.md
  - docs/start/browser-wallets.md
---
# 🧪 Develop & Test Without Real Funds

HardKAS strictly partitions **Execution Worlds** so simulated runs and real nodes never mix:

**1. Simulated Ledger** · `network: simulated`
Local UTXO ledger (`.hardkas/localnet.json`) with synthetic accounts (`alice` … `erin`, 1000 KAS each). Instant, no Docker — ideal for the fast inner loop.
`{ mode: "simulator", domain: "kaspa-l1", network: "simulated" }`

**2. Localnet / Simnet** · real `rusty-kaspad` v2.1.0 node
Real node in Docker on Kaspa `simnet` with real Proof-of-Work, CPU mining, UTXO index, and Kaspa Script validation.
`{ mode: "localnet", domain: "kaspa-l1", network: "simnet" }`

**3. Testnet-10 (experimental opt-in)** · remote RPC node when you hold test KAS (`kaspatest:`).

> ⚠️ **Simulator ≠ Kaspa simnet.** `simulated` executes no Kaspa script and is **never network evidence**. Only a real node's answer counts.

🔒 **Mainnet is NO-GO & locked down:** `MAINNET_CONNECTION_DISABLED`, `MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED`. No flag or config option enables it.

<!-- embed -->
# 🐳 Managed Localnet (Node, Mining & Treasury)

Start a managed `rusty-kaspad` v2.1.0 container (`--profile toccata-v2` / `--toccata`), mine, and fund dev accounts:
```bash
npx hardkas localnet start --profile toccata-v2
npx hardkas localnet status --json
npx hardkas localnet fund alice --profile toccata-v2
```
**Treasury seeding (alpha)** — fund `alice` … `erin` to an exact balance in one command, or start fresh:
```bash
npx hardkas localnet start --profile toccata-v2 --seed --seed-amount 100
npx hardkas localnet seed --profile toccata-v2 --amount 100 --only-empty
npx hardkas localnet fund alice --profile toccata-v2 --treasury --amount 250
npx hardkas localnet stop
npx hardkas localnet reset   # wipe .hardkas/kaspad and start clean
```
Managed localnet publishes `127.0.0.1` ports `16210` (gRPC), `17210` (Borsh wRPC), and `18210` (JSON wRPC). Note: `localnet` treasury keys are public by design and restricted to `simnet`.

<!-- embed -->
# 🛠️ Run Your Own Simnet Node (Docker)

To control your own container and ports using the exact pinned digests:

**Start the node** (JSON wRPC on `127.0.0.1:26510`)
```bash
docker run -d --name my-simnet -p 127.0.0.1:26510:26510 -v "$HOME/hardkas-simnet:/app/data" kaspanet/rusty-kaspad:v2.1.0@sha256:f85da74b9514584451f83a2cbea3aa93f700248302fe7e3e0ab17288f93c905b kaspad --yes --nologfiles --disable-upnp --simnet --utxoindex --appdir=/app/data --rpclisten=127.0.0.1:26511 --rpclisten-json=0.0.0.0:26510 --listen=127.0.0.1:26512 --enable-unsynced-mining --externalip=127.0.0.1 --nodnsseed
```
**Check identity & start CPU miner** (coinbase rewards mature after 1,000 DAA on simnet)
```bash
npx hardkas rpc info --url ws://127.0.0.1:26510
docker run -d --name my-simnet-miner --network container:my-simnet kaspanet/cpuminer@sha256:60f78ab2828ab24b249c99210eee5a2825303a5226154260dd021ff26d46748b --mining-address <miner-address> --kaspad-address 127.0.0.1 --port 26511 --threads 1 --mine-when-not-synced --throttle 20
```
📖 [Build on your own simnet](repo:docs/start/build-on-simnet.md) · [Run your own simnet node](repo:docs/start/simnet-node.md) (with PowerShell commands)

<!-- embed -->
# 🌐 Testnet-10, Browser Wallets & HD Wallets (Experimental)

**Public Testnet-10 Opt-In** — requires both `experimental: true` and `network: { allowPublic: true }` plus your own node URL in `hardkas.config.ts`:
```ts
export default {
  execution: { default: "tn10", targets: { tn10: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
  networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "<your Testnet-10 node>" } },
  network: { allowPublic: true },
  experimental: true
};
```
Create a keystore (`accounts real generate --network testnet-10 --ecdsa` also supported) and fund via a Testnet-10 faucet.

**Browser Wallets (`@hardkas/sdk/client`)**
• **KasWare**, **Kastle**, and **Kaspire**: HardKAS plans, the wallet signs SIGHASH_ALL inputs only, HardKAS verifies every signature/output before sending (a wallet never broadcasts).
• Test real extensions safely on Testnet-10 via `hardkas dev --headless` → `http://localhost:7420/wallet-probe`.

**Recoverable HD Wallets (experimental)**
• `npx hardkas wallet hd create|import|import-watch-only|list|address|balance|send` (BIP39 + Kaspa BIP32 in Argon2id/AES-256-GCM keystores).

📖 [Testnet-10 Guide](repo:docs/start/testnet-10.md) · [Browser Wallets](repo:docs/start/browser-wallets.md)
