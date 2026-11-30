import { renderQrSvg } from "./qr.js";
import {
  buildKaspaUri,
  copyAndNotify,
  deriveAccount,
  executeMobilePayment,
  formatError,
  getDeviceSummary,
  loadOrCreatePrivateKey,
  parseKaspaUri,
  previewPsktQr,
  refreshNodeAndBalance,
  rotatePrivateKey,
  runOnDeviceSdkDiagnostics,
  savePrivateKey,
  signPsktQrOnDevice,
  sompiToKasDisplay,
  type NodeSnapshot
} from "./wallet-core.js";
import type { MobileAccount, MobileSignatureScheme } from "@hardkas/sdk/mobile";

interface BroadcastHistoryItem {
  readonly txId: string;
  readonly toAddress: string;
  readonly amountKas: string;
  readonly scheme: MobileSignatureScheme;
  readonly timestamp: string;
}

let privateKeyHex = "";
let storageBackend = "";
let networkId = "simnet";
let scheme: MobileSignatureScheme = "schnorr";
let account: MobileAccount;
let latestSnapshot: NodeSnapshot | undefined;
const txHistory: BroadcastHistoryItem[] = [];

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(msg: string): void {
  const el = byId<HTMLDivElement>("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}

function setConnectionState(kind: "idle" | "ok" | "err" | "busy", label: string): void {
  const dot = byId<HTMLSpanElement>("conn-dot");
  dot.className = `dot dot-${kind}`;
  byId<HTMLSpanElement>("conn-label").textContent = label;
}

function updateAccountUi(): void {
  if (networkId === "mainnet") {
    byId<HTMLSpanElement>("net-chip").textContent = "mainnet (policy blocked)";
    byId<HTMLDivElement>("wallet-address").textContent = "Mainnet disabled in HardKAS 1.0.1";
    byId<HTMLDivElement>("wallet-qr").innerHTML = "";
    return;
  }
  account = deriveAccount(privateKeyHex, networkId, scheme);
  byId<HTMLSpanElement>("net-chip").textContent = `${networkId} · ${scheme}`;
  byId<HTMLSpanElement>("key-storage-label").textContent = storageBackend;
  byId<HTMLDivElement>("wallet-address").textContent = account.address;
  byId<HTMLDivElement>("wallet-qr").innerHTML = renderQrSvg(account.address, account.address);
  console.info(`HARDKAS_ADDRESS:${scheme}:${account.address}`);
}

function renderUtxoAndHistory(): void {
  const container = byId<HTMLDivElement>("utxo-list");
  const blocks: string[] = [];

  for (const tx of txHistory.slice(0, 5)) {
    blocks.push(
      `<div class="row-item"><div class="row-head"><span class="badge-ok">Broadcasted (${escapeHtml(tx.scheme)})</span><span class="mono">${escapeHtml(tx.amountKas)} KAS</span></div><div class="mono small muted">txId: ${escapeHtml(tx.txId.slice(0, 24))}...</div></div>`
    );
  }

  if (latestSnapshot) {
    if (latestSnapshot.utxos.length === 0) {
      blocks.push(`<div class="muted small">0 UTXOs at this address on ${escapeHtml(latestSnapshot.networkId)}.</div>`);
    } else {
      for (const u of latestSnapshot.utxos.slice(0, 10)) {
        const covTag = u.utxoEntry.covenantId ? `<span style="color:var(--warn)">covenant</span>` : `<span class="badge-ok">spendable</span>`;
        blocks.push(
          `<div class="row-item"><div class="row-head">${covTag}<span class="mono">${escapeHtml(sompiToKasDisplay(u.amountSompi))} KAS</span></div><div class="mono small muted">${escapeHtml(u.outpoint.transactionId.slice(0, 20))}...:${u.outpoint.index} · DAA ${escapeHtml(u.utxoEntry.blockDaaScore)}</div></div>`
        );
      }
    }
  } else {
    blocks.push(`<div class="muted small">Tap Connect to query UTXOs over MobileKaspaRpcClient.</div>`);
  }

  container.innerHTML = blocks.join("");
}

async function handleSync(): Promise<void> {
  const endpoint = byId<HTMLInputElement>("rpc-url").value.trim();
  setConnectionState("busy", "Syncing...");
  try {
    updateAccountUi();
    if (networkId === "mainnet") {
      // Trigger real policy check inside MobileKaspaRpcClient so error matches core/sdk contract
      await refreshNodeAndBalance(endpoint, "mainnet", "kaspa:qr0000000000000000000000000000000000000000000000000000000");
      return;
    }
    const snap = await refreshNodeAndBalance(endpoint, networkId, account.address);
    latestSnapshot = snap;
    setConnectionState("ok", snap.isSynced ? "Synced" : "Not Synced");
    byId<HTMLSpanElement>("balance-kas").textContent = snap.balanceKas;
    byId<HTMLDivElement>("balance-meta").textContent =
      `${snap.balanceSompi} sompi · ${snap.spendableCount} spendable / ${snap.covenantCount} covenant`;
    byId<HTMLDivElement>("daa-score").textContent = `${snap.virtualDaaScore} (v${snap.serverVersion})`;
    renderUtxoAndHistory();
  } catch (err) {
    setConnectionState("err", "Blocked/Err");
    showToast(formatError(err));
  }
}

function handleIncomingDeepLink(uri: string): void {
  if (!uri) return;
  try {
    if (uri.startsWith("hardkas:pskt:v1:")) {
      byId<HTMLTextAreaElement>("pskt-input").value = uri;
      activateTab("tab-pskt");
      handlePsktInspect();
      showToast("PSKT QR loaded via deep link");
      return;
    }
    const parsed = parseKaspaUri(uri);
    byId<HTMLInputElement>("send-to").value = parsed.address;
    if (parsed.amountSompi !== undefined) {
      byId<HTMLInputElement>("send-amount").value = sompiToKasDisplay(parsed.amountSompi);
    }
    activateTab("tab-send");
    showToast("Kaspa URI loaded");
  } catch (err) {
    showToast(formatError(err));
  }
}

function handlePsktInspect(): void {
  const raw = byId<HTMLTextAreaElement>("pskt-input").value.trim();
  const out = byId<HTMLDivElement>("pskt-preview");
  try {
    const { preview } = previewPsktQr(raw);
    if (account) {
      const matching = preview.inputs
        .filter((inp) => inp.address === account.address)
        .map((inp) => inp.index);
      if (matching.length > 0) {
        byId<HTMLInputElement>("pskt-inputs-idx").value = matching.join(",");
      }
    }
    out.textContent = JSON.stringify(preview, null, 2);
  } catch (err) {
    out.textContent = `Refused: ${formatError(err)}`;
  }
}

async function handlePsktSign(): Promise<void> {
  const raw = byId<HTMLTextAreaElement>("pskt-input").value.trim();
  const endpoint = byId<HTMLInputElement>("rpc-url").value.trim();
  const participantId = byId<HTMLInputElement>("pskt-participant").value.trim() || "android-signer";
  const indexes = byId<HTMLInputElement>("pskt-inputs-idx")
    .value.split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0);
  const out = byId<HTMLDivElement>("pskt-preview");
  out.textContent = "Verifying UTXOs on node and signing in pure JS...";
  try {
    const res = await signPsktQrOnDevice({
      qrOrJson: raw,
      endpoint,
      networkId,
      privateKeyHex,
      participantId,
      inputIndexes: indexes.length > 0 ? indexes : [0]
    });
    byId<HTMLTextAreaElement>("pskt-input").value = res.qrPayload;
    out.textContent = `SIGNED (rev ${res.signedSession.revision}, adapter=${res.signedSession.runtimeBinding.adapterId})\n\n${JSON.stringify(res.preview, null, 2)}`;
    const chunkSize = 1800;
    const partsCount = Math.ceil(res.qrPayload.length / chunkSize);
    for (let i = 0; i < partsCount; i++) {
      console.info(`HARDKAS_PSKT_PART:${i}/${partsCount}:${res.qrPayload.slice(i * chunkSize, (i + 1) * chunkSize)}`);
    }
    showToast("PSKT signed locally on device");
  } catch (err) {
    out.textContent = `Refused: ${formatError(err)}`;
  }
}

function activateTab(tabId: string): void {
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.toggle("active", el.id === tabId));
  document.querySelectorAll(".tab-btn").forEach((el) => {
    const btn = el as HTMLButtonElement;
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });
}

function bootstrap(): void {
  const loaded = loadOrCreatePrivateKey();
  privateKeyHex = loaded.privateKeyHex;
  storageBackend = loaded.storageBackend;

  const devInfo = getDeviceSummary();
  byId<HTMLDivElement>("runtime-badge").textContent =
    devInfo.model ? `${String(devInfo.model)} · Android ${String(devInfo.release ?? "")}` : "Portable WebView · No WASM";
  byId<HTMLDivElement>("device-info").textContent = JSON.stringify(devInfo, null, 2);

  updateAccountUi();
  renderUtxoAndHistory();

  document.querySelectorAll(".tab-btn").forEach((el) => {
    el.addEventListener("click", () => {
      const target = (el as HTMLButtonElement).dataset.tab;
      if (target) activateTab(target);
    });
  });

  byId<HTMLButtonElement>("scheme-schnorr").addEventListener("click", () => {
    scheme = "schnorr";
    byId<HTMLButtonElement>("scheme-schnorr").classList.add("active");
    byId<HTMLButtonElement>("scheme-ecdsa").classList.remove("active");
    updateAccountUi();
    void handleSync();
  });

  byId<HTMLButtonElement>("scheme-ecdsa").addEventListener("click", () => {
    scheme = "ecdsa";
    byId<HTMLButtonElement>("scheme-ecdsa").classList.add("active");
    byId<HTMLButtonElement>("scheme-schnorr").classList.remove("active");
    updateAccountUi();
    void handleSync();
  });

  document.querySelectorAll(".preset-btn").forEach((el) => {
    el.addEventListener("click", () => {
      const btn = el as HTMLButtonElement;
      document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      if (btn.dataset.url) byId<HTMLInputElement>("rpc-url").value = btn.dataset.url;
      if (btn.dataset.net) {
        networkId = btn.dataset.net;
        byId<HTMLSelectElement>("network-select").value = networkId;
      }
      updateAccountUi();
      void handleSync();
    });
  });

  byId<HTMLSelectElement>("network-select").addEventListener("change", (ev) => {
    networkId = (ev.target as HTMLSelectElement).value;
    updateAccountUi();
  });

  byId<HTMLButtonElement>("btn-sync").addEventListener("click", () => {
    void handleSync();
  });

  byId<HTMLButtonElement>("btn-copy-addr").addEventListener("click", () => {
    if (!account) return;
    copyAndNotify("Kaspa Address", account.address);
    showToast("Address copied");
  });

  byId<HTMLButtonElement>("btn-copy-uri").addEventListener("click", () => {
    if (!account) return;
    const uri = buildKaspaUri({ address: account.address, amountKas: "1", label: "HardKAS Pocket" });
    copyAndNotify("Kaspa URI", uri);
    showToast("Payment URI copied");
  });

  byId<HTMLButtonElement>("btn-parse-uri").addEventListener("click", () => {
    handleIncomingDeepLink(byId<HTMLInputElement>("uri-import").value.trim());
  });

  byId<HTMLButtonElement>("btn-fill-self").addEventListener("click", () => {
    if (account) byId<HTMLInputElement>("send-to").value = account.address;
    byId<HTMLInputElement>("send-amount").value = "0.25";
    byId<HTMLInputElement>("send-fee").value = "300000";
  });

  byId<HTMLButtonElement>("btn-send-tx").addEventListener("click", async () => {
    const out = byId<HTMLDivElement>("send-result");
    const endpoint = byId<HTMLInputElement>("rpc-url").value.trim();
    const toAddress = byId<HTMLInputElement>("send-to").value.trim();
    const amountKas = byId<HTMLInputElement>("send-amount").value.trim();
    const feeSompi = byId<HTMLInputElement>("send-fee").value.trim();
    out.textContent = "Planning UTXOs & signing pure-JS v0 transaction...";
    try {
      const res = await executeMobilePayment({
        endpoint,
        networkId,
        privateKeyHex,
        scheme,
        fromAddress: account.address,
        toAddress,
        amountKas,
        feeSompi
      });
      txHistory.unshift({
        txId: res.transactionId,
        toAddress,
        amountKas,
        scheme,
        timestamp: new Date().toISOString()
      });
      out.textContent = `ACCEPTED BY NODE\ntxId: ${res.transactionId}\ninputs: ${res.inputCount} · change: ${sompiToKasDisplay(res.changeSompi)} KAS`;
      showToast(`Broadcasted ${res.transactionId.slice(0, 12)}...`);
      await handleSync();
    } catch (err) {
      out.textContent = `ERROR: ${formatError(err)}`;
      showToast(formatError(err));
    }
  });

  byId<HTMLButtonElement>("btn-pskt-inspect").addEventListener("click", handlePsktInspect);
  byId<HTMLButtonElement>("btn-pskt-sign").addEventListener("click", () => {
    void handlePsktSign();
  });
  byId<HTMLButtonElement>("btn-pskt-copy").addEventListener("click", () => {
    const val = byId<HTMLTextAreaElement>("pskt-input").value.trim();
    if (!val) {
      showToast("Nothing to copy");
      return;
    }
    copyAndNotify("PSKT Session QR", val);
    showToast("PSKT QR copied");
  });

  byId<HTMLButtonElement>("btn-run-diag").addEventListener("click", async () => {
    const list = byId<HTMLDivElement>("diag-list");
    list.textContent = "Running on-device suite...";
    const results = await runOnDeviceSdkDiagnostics(networkId, privateKeyHex);
    list.innerHTML = results
      .map(
        (r) =>
          `<div class="row-item"><div class="row-head"><span>${escapeHtml(r.name)}</span><span class="${r.ok ? "badge-ok" : "badge-fail"}">${r.ok ? "PASS" : "FAIL"}</span></div><div class="mono small muted">${escapeHtml(r.detail)}</div></div>`
      )
      .join("");
  });

  byId<HTMLButtonElement>("btn-rotate-key").addEventListener("click", () => {
    const rotated = rotatePrivateKey();
    privateKeyHex = rotated.privateKeyHex;
    storageBackend = rotated.storageBackend;
    latestSnapshot = undefined;
    updateAccountUi();
    renderUtxoAndHistory();
    showToast("Rotated wallet key in Keystore");
  });

  byId<HTMLButtonElement>("btn-import-key").addEventListener("click", () => {
    const hex = byId<HTMLInputElement>("import-hex").value.trim().toLowerCase();
    try {
      storageBackend = savePrivateKey(hex);
      privateKeyHex = hex;
      byId<HTMLInputElement>("import-hex").value = "";
      updateAccountUi();
      showToast("Key imported");
      void handleSync();
    } catch (err) {
      showToast(formatError(err));
    }
  });

  window.__hardkasDeepLinkHandler = handleIncomingDeepLink;
  if (window.KaspaAndroid?.consumePendingDeepLink) {
    const pending = window.KaspaAndroid.consumePendingDeepLink();
    if (pending) handleIncomingDeepLink(pending);
  }

  void handleSync();
}

document.addEventListener("DOMContentLoaded", bootstrap);
