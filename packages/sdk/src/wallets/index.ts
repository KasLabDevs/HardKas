/*
 * R3-C · the browser wallet signer, BROWSER-SAFE: everything this file exports runs in a page (no Node import, no Node
 * global, only relative imports of browser-safe modules; packages/sdk/test/wallet-browser-signer.test.ts checks it).
 * The HardKAS side (plan, verify against the expected key, assemble, send, record) is wallet-payments.ts and
 * sdk.covenants, which are Node.
 */
export {
  BROWSER_WALLET_KINDS,
  WALLET_SIGN_REQUEST_SCHEMA,
  connectBrowserWallet,
  deriveWalletSignSummary,
  describeBrowserWallet,
  detectBrowserWallets,
  formatWalletSignSummary,
  validateWalletSignSummary,
  walletSignCallOf,
  type BrowserWalletKind,
  type BrowserWalletSession,
  type ConnectBrowserWalletOptions,
  type WalletSignCall,
  type WalletSignExpectation,
  type WalletSignOptions,
  type WalletSignRequest,
  type WalletSignSummary,
  type WalletSignedMessage,
  type WalletSignedTransaction
} from "./browser-signer.js";
// R1-5 · the strict reading of a payment request's transaction, from which its summary is derived
export {
  readWalletPaymentTransaction,
  type WalletPaymentReading,
  type WalletPaymentReadingResult,
  type WalletSummaryOutput
} from "./wallet-transaction.js";
export {
  normalizeWalletMessageSignature,
  verifyWalletMessageSignature,
  type KaspaMessageVerifier,
  type WalletMessageSignature,
  type WalletMessageSignatureShape
} from "./message-signature.js";
export { checkWalletSignedTransaction, type WalletSignatureCheck } from "./signed-transaction-check.js";
export { WalletSignerError } from "./errors.js";
export { addressNetworkFamily, isMainnetName, networkFamilyOf, walletNetworkIdOf, type WalletNetworkFamily } from "./networks.js";
