// TX-SEND-STAGE-1: the dev server's reading of where a failed `sdk.tx.send` stood (the SDK's `txSendFailureStage`).
//
// `sdk.tx.send` marks every error that leaves it once its submit call started: an own, non-writable, non-configurable
// property under the registered symbol below, valued "node-rejected" (the node's own refusal of the transaction) or
// "may-have-reached-node" (anything else after the submit call started). No mark: the error left before the submit call
// ("before-submit"), and only then may its code say that nothing was sent (send-guard.ts classifySendFailure).
//
// The key is copied here (Symbol.for, so it is the same symbol in every copy) rather than read from the SDK module, so
// that the route reads it the same way whatever SDK object it was handed; a test pins it to the SDK's TX_SEND_STAGE_KEY
// and checks that both readings agree. A mark that cannot be read, or holds another value, reads as
// "may-have-reached-node" (the payment stays blocked).

import type { SendFailureStage } from "./send-guard.js";

/** The SDK's TX_SEND_STAGE_KEY (pinned by test/tx-send-stage-classify.test.ts). */
export const TX_SEND_STAGE_KEY: symbol = Symbol.for("@hardkas/sdk:tx-send-stage");

/** Where the SDK says a failed send stood; the same answer as the SDK's txSendFailureStage. */
export function sendFailureStageOf(error: unknown): SendFailureStage {
  if ((typeof error !== "object" || error === null) && typeof error !== "function") return "before-submit";
  let mark: PropertyDescriptor | undefined;
  try {
    mark = Object.getOwnPropertyDescriptor(error, TX_SEND_STAGE_KEY);
  } catch {
    return "may-have-reached-node";
  }
  if (mark === undefined) return "before-submit";
  return "value" in mark && mark.value === "node-rejected" ? "node-rejected" : "may-have-reached-node";
}

/** An error's `code` and text, read once and safely (an error whose fields cannot be read has no code: unknown). */
export function sendErrorFacts(error: unknown): { code: string | undefined; message: string } {
  let code: string | undefined;
  let message: string;
  try {
    const c = (error as { code?: unknown } | null | undefined)?.code;
    code = typeof c === "string" ? c : undefined;
  } catch {
    code = undefined;
  }
  try {
    message = error instanceof Error ? String(error.message) : String(error);
  } catch {
    message = "an error whose text could not be read";
  }
  return { code, message };
}
