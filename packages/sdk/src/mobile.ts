export * from "./mobile/wallet.js";
export * from "./mobile/uri.js";
export * from "./mobile/rpc-client.js";
export * from "./mobile/tx.js";
export * from "./mobile/pskt.js";
export * from "./client.js";
export * from "./wallets/index.js";

export type { PortableTxPlanInput, PsktSignContext, PsktUtxoSource } from "./pskt/portable.js";
export type {
  KaspaSighashTransaction,
  KaspaSighashUtxo,
  PortableSigningPayload,
  PortableSigningSession,
  PsktAdapterKind,
  PsktAdapterTrustProfile,
  PsktInspection,
  PsktRuntimeAdapter,
  PsktRuntimeCapabilities,
  PsktSignRequest,
  SessionAttestation,
  SigningSessionState
} from "@hardkas/core/portable";

export {
  HardkasError,
  SIGHASH_ALL,
  addressToPskbScriptPublicKeyHex,
  addressToScriptPublicKey,
  base64ToBytes,
  buildP2pkSignatureScriptHex,
  buildP2shSignatureScriptHex,
  buildScriptPushSequence,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  clearPortableKaspaWasm,
  computeKaspaTransactionId,
  computeKaspaTransactionIdV0,
  covenantIdOfUtxo,
  decodeKaspaAddress,
  ecdsaCompressedPublicKey,
  encodeKaspaAddress,
  generateSecp256k1PrivateKeyHex,
  getPortableKaspaWasm,
  hexToBytes,
  isCovenantUtxoEntry,
  isValidKaspaAddress,
  isValidSecp256k1PrivateKeyHex,
  kaspaAddressPrefixForNetwork,
  kaspaEcdsaSignatureHash,
  kaspaNetworkIdForPrefix,
  kaspaSchnorrSignatureHash,
  partitionCovenantUtxoEntries,
  redactUrlCredentials,
  redactUrlCredentialsInText,
  registerPortableKaspaWasm,
  schnorrPublicKey,
  schnorrXOnlyPublicKey,
  scriptBuilderAddData,
  scriptPublicKeyToAddress,
  sha256Bytes,
  sha256Hex,
  signKaspaInputEcdsa,
  signKaspaInputSchnorr,
  utf8ToBytes,
  verifyKaspaInputSignature,
  verifyKaspaInputSignatureEcdsa,
  zeroBytes
} from "@hardkas/core/portable";
