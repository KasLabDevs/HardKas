import {
  HardkasError,
  MobileKaspaRpcClient,
  buildKaspaUri,
  createMobileAccount,
  decodeMobileSessionQr,
  encodeMobileSessionQr,
  generateMobilePrivateKey,
  hexToBytes,
  inspectPortablePsktSession,
  kasToSompi,
  parseKaspaUri,
  partitionCovenantUtxoEntries,
  planSimpleMobilePayment,
  signMobileTransaction,
  signPortablePsktSession,
  sompiToKasDisplay,
  verifyKaspaInputSignature,
  verifyKaspaInputSignatureEcdsa,
  type MobileAccount,
  type MobileSignatureScheme,
  type MobileUtxoEntry,
  type PortablePsktSessionPreview,
  type PortableSigningSession,
  type SignedMobileTransactionResult
} from "@hardkas/sdk/mobile";

export interface KaspaAndroidNativeBridge {
  getDeviceInfo(): string;
  saveSecure(key: string, value: string): boolean;
  loadSecure(key: string): string;
  clearSecure(key: string): boolean;
  copyText(label: string, text: string): void;
  showToast(message: string): void;
  randomHex(byteCount: number): string;
  consumePendingDeepLink?(): string;
}

declare global {
  interface Window {
    KaspaAndroid?: KaspaAndroidNativeBridge;
    __hardkasDeepLinkHandler?: (uri: string) => void;
  }
}

export interface NodeSnapshot {
  readonly endpoint: string;
  readonly networkId: string;
  readonly serverVersion: string;
  readonly isSynced: boolean;
  readonly virtualDaaScore: string;
  readonly utxos: readonly MobileUtxoEntry[];
  readonly spendableCount: number;
  readonly covenantCount: number;
  readonly balanceSompi: string;
  readonly balanceKas: string;
}

export interface DiagnosticCheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const STORAGE_KEY_PRIV = "hardkas.mobile.privkey.v1";

export function hasAndroidBridge(): boolean {
  return typeof window !== "undefined" && typeof window.KaspaAndroid === "object" && window.KaspaAndroid !== null;
}

export function getDeviceSummary(): Record<string, unknown> {
  if (hasAndroidBridge()) {
    try {
      return JSON.parse(window.KaspaAndroid!.getDeviceInfo());
    } catch {
      return { runtime: "android-webview" };
    }
  }
  return {
    runtime: "web-preview",
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "unknown"
  };
}

export function loadOrCreatePrivateKey(): { privateKeyHex: string; storageBackend: string } {
  if (hasAndroidBridge()) {
    const existing = window.KaspaAndroid!.loadSecure(STORAGE_KEY_PRIV);
    if (/^[0-9a-f]{64}$/i.test(existing)) {
      return { privateKeyHex: existing.toLowerCase(), storageBackend: "AndroidKeyStore AES-GCM" };
    }
    const entropyHex = window.KaspaAndroid!.randomHex(32);
    const created = generateMobilePrivateKey(hexToBytes(entropyHex, "android randomHex"));
    window.KaspaAndroid!.saveSecure(STORAGE_KEY_PRIV, created);
    return { privateKeyHex: created, storageBackend: "AndroidKeyStore AES-GCM" };
  }
  const existing = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY_PRIV) : null;
  if (existing && /^[0-9a-f]{64}$/i.test(existing)) {
    return { privateKeyHex: existing.toLowerCase(), storageBackend: "Web localStorage" };
  }
  const created = generateMobilePrivateKey();
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY_PRIV, created);
  return { privateKeyHex: created, storageBackend: "Web localStorage" };
}

export function savePrivateKey(privateKeyHex: string): string {
  const clean = privateKeyHex.trim().toLowerCase();
  // Validate via derive first so malformed keys never get stored
  createMobileAccount({ privateKeyHex: clean, networkId: "simnet", scheme: "schnorr" });
  if (hasAndroidBridge()) {
    window.KaspaAndroid!.saveSecure(STORAGE_KEY_PRIV, clean);
    return "AndroidKeyStore AES-GCM";
  }
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY_PRIV, clean);
  return "Web localStorage";
}

export function rotatePrivateKey(): { privateKeyHex: string; storageBackend: string } {
  const fresh = hasAndroidBridge()
    ? generateMobilePrivateKey(hexToBytes(window.KaspaAndroid!.randomHex(32), "android randomHex"))
    : generateMobilePrivateKey();
  const storageBackend = savePrivateKey(fresh);
  return { privateKeyHex: fresh, storageBackend };
}

export function deriveAccount(
  privateKeyHex: string,
  networkId: string,
  scheme: MobileSignatureScheme
): MobileAccount {
  return createMobileAccount({ privateKeyHex, networkId, scheme });
}

export function copyAndNotify(label: string, text: string): void {
  if (hasAndroidBridge()) {
    window.KaspaAndroid!.copyText(label, text);
    return;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text);
  }
}

export async function refreshNodeAndBalance(
  endpoint: string,
  networkId: string,
  address: string
): Promise<NodeSnapshot> {
  const rpc = new MobileKaspaRpcClient(endpoint, { expectedNetworkId: networkId, requestTimeoutMs: 12_000 });
  await rpc.connect();
  try {
    const [info, dag, utxos] = await Promise.all([
      rpc.getServerInfo(),
      rpc.getBlockDagInfo(),
      rpc.getUtxosByAddress(address)
    ]);
    const { spendable, covenant } = partitionCovenantUtxoEntries(utxos);
    const totalSompi = spendable.reduce((sum, u) => sum + BigInt(u.amountSompi), 0n);
    return {
      endpoint: rpc.endpoint,
      networkId: String(info?.networkId ?? dag?.network ?? networkId),
      serverVersion: String(info?.serverVersion ?? "unknown"),
      isSynced: Boolean(info?.isSynced),
      virtualDaaScore: String(info?.virtualDaaScore ?? dag?.virtualDaaScore ?? "0"),
      utxos,
      spendableCount: spendable.length,
      covenantCount: covenant.length,
      balanceSompi: totalSompi.toString(),
      balanceKas: sompiToKasDisplay(totalSompi)
    };
  } finally {
    await rpc.close();
  }
}

export async function executeMobilePayment(input: {
  readonly endpoint: string;
  readonly networkId: string;
  readonly privateKeyHex: string;
  readonly scheme: MobileSignatureScheme;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly amountKas: string;
  readonly feeSompi: string;
}): Promise<{
  readonly transactionId: string;
  readonly signed: SignedMobileTransactionResult;
  readonly inputCount: number;
  readonly changeSompi: string;
}> {
  const amountSompi = kasToSompi(input.amountKas);
  const feeSompi = BigInt(String(input.feeSompi || "50000").trim());
  const rpc = new MobileKaspaRpcClient(input.endpoint, {
    expectedNetworkId: input.networkId,
    requestTimeoutMs: 15_000
  });
  await rpc.connect();
  try {
    const utxos = await rpc.getUtxosByAddress(input.fromAddress);
    const plan = planSimpleMobilePayment({
      networkId: input.networkId,
      fromAddress: input.fromAddress,
      toAddress: input.toAddress,
      amountSompi,
      feeSompi,
      utxos
    });
    // MAINNET-PATH-AUDIT MA-01: the signer's own network and what its node lists at the signing address
    const signed = signMobileTransaction({
      plan,
      networkId: input.networkId,
      nodeUtxos: utxos,
      privateKeyHex: input.privateKeyHex,
      scheme: input.scheme
    });
    const submitted = await rpc.submitTransaction(signed.transaction);
    return {
      transactionId: submitted.transactionId || signed.transactionId,
      signed,
      inputCount: plan.inputs.length,
      changeSompi: plan.change?.amountSompi ?? "0"
    };
  } finally {
    await rpc.close();
  }
}

export function previewPsktQr(qrOrJson: string): {
  readonly session: PortableSigningSession;
  readonly preview: PortablePsktSessionPreview;
} {
  const session = decodeMobileSessionQr(qrOrJson);
  const preview = inspectPortablePsktSession(session);
  return { session, preview };
}

export async function signPsktQrOnDevice(input: {
  readonly qrOrJson: string;
  readonly endpoint: string;
  readonly networkId: string;
  readonly privateKeyHex: string;
  readonly participantId: string;
  readonly inputIndexes: readonly number[];
}): Promise<{
  readonly signedSession: PortableSigningSession;
  readonly qrPayload: string;
  readonly preview: PortablePsktSessionPreview;
}> {
  const session = decodeMobileSessionQr(input.qrOrJson);
  const rpc = new MobileKaspaRpcClient(input.endpoint, {
    expectedNetworkId: input.networkId,
    requestTimeoutMs: 15_000
  });
  await rpc.connect();
  try {
    const keyBytes = hexToBytes(input.privateKeyHex, "mobile PSKT key");
    const signedSession = await signPortablePsktSession(
      session,
      {
        participantId: input.participantId || "android-device",
        keyMaterial: keyBytes,
        inputIndexes: input.inputIndexes
      },
      { networkId: input.networkId, node: rpc }
    );
    return {
      signedSession,
      qrPayload: encodeMobileSessionQr(signedSession),
      preview: inspectPortablePsktSession(signedSession)
    };
  } finally {
    await rpc.close();
  }
}

/** Run self-contained @hardkas/sdk/mobile verification directly inside the Android WebView JS engine. */
export async function runOnDeviceSdkDiagnostics(
  networkId: string,
  privateKeyHex: string
): Promise<DiagnosticCheckResult[]> {
  const out: DiagnosticCheckResult[] = [];
  const net = networkId === "mainnet" ? "simnet" : networkId;

  // 1. Pure-JS Schnorr + ECDSA CashAddr derivation
  const accS = createMobileAccount({ privateKeyHex, networkId: net, scheme: "schnorr" });
  const accE = createMobileAccount({ privateKeyHex, networkId: net, scheme: "ecdsa" });
  out.push({
    name: "CashAddr Schnorr + ECDSA (0xab)",
    ok: accS.address.includes(":") && accE.scriptPublicKey.script.endsWith("ab"),
    detail: `Schnorr=${accS.address.slice(0, 22)}... ECDSA=${accE.scriptPublicKey.script.slice(-6)}`
  });

  // 2. Lossless Kaspa URI roundtrip
  const uri = buildKaspaUri({ address: accS.address, amountSompi: 250_000_000n, label: "Android", message: "Test" });
  const parsed = parseKaspaUri(uri);
  out.push({
    name: "Kaspa URI encode/decode (BigInt)",
    ok: parsed.address === accS.address && parsed.amountSompi === 250_000_000n,
    detail: `${parsed.amountSompi} sompi on ${parsed.networkId}`
  });

  // 3. Pure-JS v0 Schnorr tx plan + sign + self-verify
  const dummyOutpoint = "aa".repeat(32);
  // offline self-test: the "node" is this list (MA-01: the signer checks every input against what its node lists)
  const selfTestUtxos = [
    { outpoint: { transactionId: dummyOutpoint, index: 0 }, amountSompi: 50_000_000n },
    { outpoint: { transactionId: "bb".repeat(32), index: 1 }, amountSompi: 99_000_000n, covenantId: "cc".repeat(32) }
  ];
  const plan = planSimpleMobilePayment({
    networkId: net,
    fromAddress: accS.address,
    toAddress: accE.address,
    amountSompi: 10_000_000n,
    feeSompi: 25_000n,
    utxos: selfTestUtxos
  });
  const signedS = signMobileTransaction({ plan, networkId: net, nodeUtxos: selfTestUtxos, privateKeyHex, scheme: "schnorr" });
  const sigS = signedS.transaction.inputs[0]!.signatureScript.slice(2);
  const okS = verifyKaspaInputSignature({
    tx: {
      version: 0,
      inputs: [{ transactionId: dummyOutpoint, index: 0, sequence: 0n, sigOpCount: 1 }],
      outputs: signedS.transaction.outputs.map((o) => ({ value: BigInt(o.value), scriptPublicKey: o.scriptPublicKey })),
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    },
    inputIndex: 0,
    utxo: { amount: 50_000_000n, scriptPublicKey: accS.scriptPublicKey },
    publicKey: accS.xOnlyPublicKeyHex,
    signature: sigS
  });
  out.push({
    name: "Tx v0 Schnorr + Covenant Filter (no WASM)",
    ok: okS && plan.inputs.length === 1 && signedS.transactionId.length === 64,
    detail: `txId=${signedS.transactionId.slice(0, 16)}... covExcluded=1`
  });

  // 4. Pure-JS v0 ECDSA sign + verify
  const ePlan = planSimpleMobilePayment({
    networkId: net,
    fromAddress: accE.address,
    toAddress: accS.address,
    amountSompi: 10_000_000n,
    feeSompi: 25_000n,
    utxos: [{ outpoint: { transactionId: dummyOutpoint, index: 1 }, amountSompi: 40_000_000n }]
  });
  const signedE = signMobileTransaction({
    plan: ePlan,
    networkId: net,
    nodeUtxos: [{ outpoint: { transactionId: dummyOutpoint, index: 1 }, amountSompi: 40_000_000n }],
    privateKeyHex,
    scheme: "ecdsa"
  });
  const okE = verifyKaspaInputSignatureEcdsa({
    tx: {
      version: 0,
      inputs: [{ transactionId: dummyOutpoint, index: 1, sequence: 0n, sigOpCount: 1 }],
      outputs: signedE.transaction.outputs.map((o) => ({ value: BigInt(o.value), scriptPublicKey: o.scriptPublicKey })),
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    },
    inputIndex: 0,
    utxo: { amount: 40_000_000n, scriptPublicKey: accE.scriptPublicKey },
    publicKey: accE.compressedPublicKeyHex,
    signature: signedE.transaction.inputs[0]!.signatureScript.slice(2)
  });
  out.push({
    name: "Tx v0 ECDSA Low-S (no WASM)",
    ok: okE && signedE.transactionId.length === 64,
    detail: `txId=${signedE.transactionId.slice(0, 16)}...`
  });

  // 5. Mainnet lockdown policy check
  let blockedMainnetSign = false;
  try {
    signMobileTransaction({
      plan: { ...plan, networkId: "mainnet" },
      networkId: net,
      nodeUtxos: selfTestUtxos,
      privateKeyHex,
      scheme: "schnorr"
    });
  } catch (e) {
    blockedMainnetSign = e instanceof HardkasError && e.code === "MAINNET_SIGNING_DISABLED";
  }
  let blockedMainnetRpc = false;
  try {
    await new MobileKaspaRpcClient("ws://127.0.0.1:18210", { expectedNetworkId: "mainnet" }).connect();
  } catch (e) {
    blockedMainnetRpc = e instanceof HardkasError && e.code === "MAINNET_CONNECTION_DISABLED";
  }
  out.push({
    name: "Mainnet Policy Lockdown (1.0.0)",
    ok: blockedMainnetSign && blockedMainnetRpc,
    detail: "MAINNET_SIGNING_DISABLED & MAINNET_CONNECTION_DISABLED enforced"
  });

  return out;
}

export { formatError };

function formatError(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    return `[${String((err as { code: unknown }).code)}] ${String((err as { message: unknown }).message)}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export { parseKaspaUri, buildKaspaUri, sompiToKasDisplay };
