import { describe, it, expect } from "vitest";
import { HardkasEscrow } from "../src/escrow.js";
import { TX_SEND_STAGE_KEY } from "../src/tx.js";
import { RpcRequestNotSentError } from "@hardkas/kaspa-rpc";

// TX-SEND-STAGE-1 (P2) · escrow's one send (sendOnce) read "not sent" from an error's code (SUBMIT_NOT_SENT), its type or
// its text ("nothing was sent") wherever the error came from — and an error with any code or text can leave tx.send
// after its submit call started. It now reads where tx.send says the send stood first: marked (after the submit call),
// the outcome is unknown, whatever the code or text. Before the submit call the old reading is unchanged.

const TXID = "ab".repeat(32);

function marked(code: string | undefined, message: string, value = "may-have-reached-node"): Error {
  const e = Object.assign(new Error(message), code ? { code } : {});
  Object.defineProperty(e, TX_SEND_STAGE_KEY, { value, writable: false, enumerable: false, configurable: false });
  return e;
}

/** escrow's sendOnce over a tx.send that throws `e`. */
async function sendOnceThrowing(e: unknown): Promise<any> {
  const escrow = new HardkasEscrow({ tx: { send: async () => Promise.reject(e) } } as any);
  return (escrow as any).sendOnce({ txId: TXID });
}

describe("TX-SEND-STAGE-1 · escrow's send: where tx.send stood decides before the code or the text", () => {
  it.each(["SUBMIT_NOT_SENT", "ALREADY_SUBMITTED", "TX_ALREADY_SUBMITTED", "NODE_NOT_SYNCED", undefined])(
    "%s after the submit call started → unknown (never not-sent, accepted or rejected)",
    async (code) => {
      const r = await sendOnceThrowing(marked(code, "Refusing. Nothing was sent or recorded."));
      expect(r.outcome).toBe("unknown");
    }
  );

  it("a transport 'not sent' error after the submit call started → unknown", async () => {
    const e = new RpcRequestNotSentError("submitTransaction was not sent");
    Object.defineProperty(e, TX_SEND_STAGE_KEY, { value: "may-have-reached-node", writable: false, configurable: false });
    expect((await sendOnceThrowing(e)).outcome).toBe("unknown");
  });

  it("an unreadable mark → unknown", async () => {
    const e = new Proxy(Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }), {
      getOwnPropertyDescriptor: () => {
        throw new Error("no");
      }
    });
    expect((await sendOnceThrowing(e)).outcome).toBe("unknown");
  });

  it("before the submit call the reading is unchanged: not sent, already held, a recorded rejection", async () => {
    expect((await sendOnceThrowing(Object.assign(new Error("x"), { code: "SUBMIT_NOT_SENT" }))).outcome).toBe("not-sent");
    expect((await sendOnceThrowing(new RpcRequestNotSentError("not sent"))).outcome).toBe("not-sent");
    expect((await sendOnceThrowing(Object.assign(new Error("Refusing. Nothing was sent or recorded."), { code: "NODE_NOT_SYNCED" }))).outcome).toBe("not-sent");
    expect((await sendOnceThrowing(Object.assign(new Error("held"), { code: "ALREADY_SUBMITTED" }))).outcome).toBe("accepted");
    const recorded = Object.assign(new Error("not sent again"), { code: "TX_ALREADY_SUBMITTED", metadata: { recordedRejection: "SEQUENCE_LOCK_REJECTED" } });
    expect((await sendOnceThrowing(recorded)).outcome).toBe("rejected");
    expect((await sendOnceThrowing(Object.assign(new Error("not sent again"), { code: "TX_ALREADY_SUBMITTED" }))).outcome).toBe("unknown");
  });
});
