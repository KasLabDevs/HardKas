// PACKAGING SMOKE · step 7 (2026-12-13): HardKAS 1.0.2 is read-only on mainnet, proved on the packed tarballs.
//
// scripts/check-packaging-smoke.mjs copies this file into the consumer project where the tarballs were installed with
// npm, and runs it there with node: every import below resolves to the installed packages, as a person's project
// resolves them. It checks what the release DOES, not only what its constants say:
//   1. @hardkas/core: the switches, and the policy refusing a mainnet signature and send (and leaving testnet alone);
//   2. @hardkas/sdk/mobile: a client opened for mainnet refuses every submit, sends the node nothing, and keeps reading;
//   3. @hardkas/sdk/client: a browser wallet is never connected for mainnet, and the wallet is never called;
//   4. the hardkas CLI: `tx send` on mainnet (a signed file, and the --from/--to shortcut) is refused with its typed code,
//      and a loopback stand-in named as the workspace's mainnet node gets no connection; `capabilities` says so.
// No network: the "nodes" are a WebSocket class in this process and a loopback TCP listener that only counts.
// Exit 0 when every check holds; 1 (naming the check) otherwise.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const consumer = process.cwd();
const require = createRequire(path.join(consumer, "package.json"));
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};
const codeOf = async (run) => {
  try {
    await run();
    return "(no refusal)";
  } catch (e) {
    return typeof e?.code === "string" ? e.code : `(no code) ${String(e?.message ?? e).slice(0, 200)}`;
  }
};

// ---------------------------------------------------------------- 1. @hardkas/core
const core = await import("@hardkas/core");
check(core.MAINNET_CONNECTIONS_ENABLED === true, "core: mainnet reads are on");
check(core.MAINNET_WALLET_SIGNING_ENABLED === false, "core: mainnet wallet signing is off");
check(core.MAINNET_BROADCAST_ENABLED === false, "core: mainnet broadcast is off");
check(core.MAINNET_TRANSACTIONS_ENABLED === false, "core: mainnet transactions are off");
for (const spelling of ["mainnet", "MAINNET", "kaspa-mainnet"]) {
  check((await codeOf(() => core.assertMainnetTransactionsDisabled("sign", [spelling]))) === "MAINNET_SIGNING_DISABLED", `core: a signature on '${spelling}' is refused (MAINNET_SIGNING_DISABLED)`);
  check((await codeOf(() => core.assertMainnetTransactionsDisabled("broadcast", ["testnet-10", spelling]))) === "MAINNET_BROADCAST_DISABLED", `core: a send that involves '${spelling}' is refused (MAINNET_BROADCAST_DISABLED)`);
}
check((await codeOf(() => core.assertMainnetTransactionsDisabled("broadcast", ["testnet-10"]))) === "(no refusal)", "core: a testnet-10 send is not refused by the mainnet policy");
check(/reads mainnet only/.test(core.mainnetSendRouteText()), "core: the send-route text says this release reads mainnet only");

// ---------------------------------------------------------------- 2. @hardkas/sdk/mobile
const mobile = await import("@hardkas/sdk/mobile");
const received = [];
/** A W3C WebSocket that is a mainnet node, in this process: it answers reads and records every method it is sent. */
class InProcessMainnetNode {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 0);
  }
  send(data) {
    const { id, method } = JSON.parse(data);
    received.push(method);
    const params =
      method === "getServerInfo"
        ? { rpcApiVersion: 1, rpcApiRevision: 0, serverVersion: "2.1.0", networkId: "mainnet", hasUtxoIndex: true, isSynced: true, virtualDaaScore: 600000000 }
        : method === "getBlockDagInfo"
          ? { network: "mainnet", blockCount: 1, headerCount: 1, tipHashes: [], virtualParentHashes: [], difficulty: 1, pastMedianTime: 0, pruningPointHash: "00", virtualDaaScore: 600000000, sink: "00" }
          : { transactionId: "ab".repeat(32) };
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, method, params }) }), 0);
  }
  close() {
    this.readyState = 3;
    setTimeout(() => this.onclose?.({}), 0);
  }
}
const rpc = new mobile.MobileKaspaRpcClient("ws://127.0.0.1:1", { expectedNetworkId: "mainnet", WebSocketImpl: InProcessMainnetNode });
await rpc.connect();
const tx = { version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "" };
for (const attempt of [1, 2]) {
  check((await codeOf(() => rpc.submitTransaction(tx, { expectedTransactionId: "ab".repeat(32) }))) === "MAINNET_BROADCAST_DISABLED", `mobile: submit #${attempt} on mainnet is refused (MAINNET_BROADCAST_DISABLED)`);
  check(rpc.isConnected() === true, `mobile: still connected after submit #${attempt}`);
}
check(String((await rpc.getBlockDagInfo())?.network) === "mainnet", "mobile: reads mainnet after the refused submits");
await rpc.close();
check(received.filter((m) => /submit/i.test(m)).length === 0, "mobile: the node was sent no submit");

// ---------------------------------------------------------------- 3. @hardkas/sdk/client
const client = await import("@hardkas/sdk/client");
for (const kind of ["kasware", "kaspire", "kastle"]) {
  const calls = [];
  const provider = new Proxy({}, { get: (_t, prop) => (prop === "then" ? undefined : (...a) => (calls.push(String(prop)), Promise.resolve(prop === "getNetwork" ? "kaspa_mainnet" : []))), has: () => true });
  const code = await codeOf(() => client.connectBrowserWallet(kind, { networkId: "mainnet", window: { [kind]: provider } }));
  check(code === "MAINNET_SIGNING_DISABLED", `client: ${kind} is not connected for mainnet (MAINNET_SIGNING_DISABLED; got ${code})`);
  check(calls.length === 0, `client: ${kind} was never called (${calls.join(", ") || "no call"})`);
}

// ---------------------------------------------------------------- 4. the hardkas CLI
// the package does not export ./package.json; it exports its bin as "@hardkas/cli/bin" (the same file as bin.hardkas)
const cliBin = require.resolve("@hardkas/cli/bin");
let connections = 0;
const listener = net.createServer((socket) => {
  connections++;
  socket.destroy();
});
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
const standInUrl = `ws://127.0.0.1:${listener.address().port}`;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-smoke-home-"));
const ws = fs.mkdtempSync(path.join(consumer, "mainnet-ws-"));
fs.mkdirSync(path.join(ws, ".hardkas"));
fs.writeFileSync(
  path.join(ws, "hardkas.config.mjs"),
  `export default ${JSON.stringify({
    experimental: true,
    network: { allowPublic: true },
    networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: standInUrl, allowMainnet: true } },
    execution: { default: "mainnet", targets: { mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet", networkConfig: "mainnet" } } }
  })};\n`
);
fs.writeFileSync(path.join(ws, "signed.json"), JSON.stringify({ schema: "hardkas.signedTx", networkId: "mainnet", execution: { mode: "rpc", network: "mainnet" } }));
const cli = (args, cwd) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cliBin, ...args], { cwd, env: { ...process.env, HARDKAS_HOME: home, NO_COLOR: "1" }, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 120000);
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (exit) => (clearTimeout(timer), resolve({ exit, stdout, stderr })));
    child.stdin.end();
  });
const envelopeCode = (stdout) => {
  for (const chunk of stdout.trim().split(/\r?\n(?=\{)/)) {
    try {
      const d = JSON.parse(chunk.slice(chunk.indexOf("{"), chunk.lastIndexOf("}") + 1));
      if (d?.ok === false && typeof d.code === "string") return d.code;
    } catch {
      // a human line
    }
  }
  return undefined;
};
try {
  for (const [label, args] of [
    ["tx send <a signed mainnet file>", ["tx", "send", "signed.json", "--network", "mainnet", "--yes", "--json"]],
    ["tx send --from --to (the shortcut)", ["tx", "send", "--from", "alice", "--to", "bob", "--amount", "1", "--network", "mainnet", "--yes", "--json"]],
    ["tx send on the workspace's own network (mainnet)", ["tx", "send", "signed.json", "--yes", "--json"]]
  ]) {
    const r = await cli(args, ws);
    const code = envelopeCode(r.stdout);
    check(code === "MAINNET_BROADCAST_DISABLED" && r.exit !== 0, `cli: ${label} is refused (MAINNET_BROADCAST_DISABLED; got ${code}, exit ${r.exit})${code ? "" : `\n${r.stdout.slice(-600)}\n${r.stderr.slice(-400)}`}`);
  }
  check(connections === 0, `cli: the workspace's mainnet node got no connection (${connections})`);
  const caps = await cli(["capabilities"], consumer);
  check(/Mainnet experimental: reads from a node you name; no signing, no broadcast/.test(caps.stdout), "cli: `hardkas capabilities` says mainnet reads only, no signing, no broadcast");
} finally {
  await new Promise((resolve) => listener.close(resolve));
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\nMAINNET READ-ONLY SMOKE FAILED: ${failures.length} check(s):\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nMAINNET READ-ONLY SMOKE PASS: the packed release signs and sends nothing on mainnet, and reads it.");
