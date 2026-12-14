import { describe, it, expect } from "vitest";

// TX-SEND-STAGE-1 (P2) · `hardkas silver test --on-node` turns one send into a verdict. It read the node's rejection from
// the code TX_SUBMISSION_REJECTED and a refusal before the broadcast from the text "nothing was sent", wherever the
// error came from — and an error with any code or text can leave tx.send after its submit call started (a plugin's
// hook, the ledger). It now reads where tx.send says the send stood first: after the submit call, only the node's own
// refusal (stage node-rejected) is a rejection, and anything else stops the run without a verdict.

const { sendForVerdict } = await import("../src/runners/silver-test-node-runner.js");
const { TX_SEND_STAGE_KEY } = await import("@hardkas/sdk");

const TXID = "cd".repeat(32);

function marked(code: string, message: string, value: string): Error {
  const e = Object.assign(new Error(message), { code });
  Object.defineProperty(e, TX_SEND_STAGE_KEY, { value, writable: false, enumerable: false, configurable: false });
  return e;
}
const throwing = (e: unknown) => () => Promise.reject(e);
async function codeOfFailure(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return e?.code;
  }
}

describe("TX-SEND-STAGE-1 · silver test --on-node: where tx.send stood decides before the code or the text", () => {
  it("TX_SUBMISSION_REJECTED marked node-rejected (the node's own refusal) → a rejection verdict", async () => {
    const r = await sendForVerdict(throwing(marked("TX_SUBMISSION_REJECTED", "Node rejected transaction", "node-rejected")), TXID, "case");
    expect(r.kind).toBe("rejected");
  });

  it.each([
    ["TX_SUBMISSION_REJECTED", "may-have-reached-node"],
    ["SUBMIT_NOT_SENT", "may-have-reached-node"],
    ["NODE_NOT_SYNCED", "may-have-reached-node"],
    ["SUBMIT_NOT_SENT", "node-rejected"]
  ])("%s marked %s → no verdict (SILVER_SUBMIT_OUTCOME_UNKNOWN), never a rejection or a refusal", async (code, stage) => {
    const failure = codeOfFailure(sendForVerdict(throwing(marked(code, "Refusing. Nothing was sent or recorded.", stage)), TXID, "case"));
    expect(await failure).toBe("SILVER_SUBMIT_OUTCOME_UNKNOWN");
  });

  it("before the submit call the reading is unchanged: a typed refusal says so, SUBMIT_NOT_SENT stops the run as not sent", async () => {
    const refused = await sendForVerdict(throwing(Object.assign(new Error("Refusing. Nothing was sent or recorded."), { code: "NODE_NOT_SYNCED" })), TXID, "case");
    expect(refused.kind).toBe("refused");
    expect(await codeOfFailure(sendForVerdict(throwing(Object.assign(new Error("x"), { code: "SUBMIT_NOT_SENT" })), TXID, "case"))).toBe("SILVER_SUBMIT_NOT_SENT");
  });
});
