import { Hono } from "hono";
import { Hardkas } from "@hardkas/sdk";
import { getQueryBackend } from "../db.js";
import { submitOutcomeOf } from "@hardkas/artifacts";
import { sendGuardFor, idempotencyKeyOf, NOT_SENT_CODES, classifySendFailure } from "./send-guard.js";
// TX-SEND-STAGE-1: where a failed sdk.tx.send stood (its code alone never says that nothing was sent)
import { sendFailureStageOf, sendErrorFacts } from "./send-stage.js";
// TX-06 / P38 (+ P35): the server's one decision on signing for a client, shared with the escrow routes (dev-autosign.ts)
import { autoSignRefusal, isMainnetDevServerNetwork, serverAllowsDevAutoSign } from "./dev-autosign.js";
import { AMOUNT_SOMPI_RULE, exactSompiOf } from "./sompi.js";

export { autoSignRefusal, isMainnetDevServerNetwork, serverAllowsDevAutoSign };

type DevEnv = { Variables: { sdk: Hardkas } };
export const dappTxRoutes = new Hono<DevEnv>();

// Helper to create the standard stable JSON envelope
function envelope(c: any, ok: boolean, data?: any, error?: any) {
  const sdk = c.get("sdk");
  return c.json(
    {
      ok,
      data,
      error,
      warnings: [],
      meta: {
        workspace: sdk?.cwd || process.cwd(),
        network: sdk?.network || "simulated",
        mode: sdk?.mode || "developer"
      }
    },
    ok ? 200 : error?.code === "BAD_REQUEST" ? 400 : 500
  );
}

// Middleware to inject SDK instance
dappTxRoutes.use("*", async (c, next) => {
  try {
    const sdk = await Hardkas.create({ cwd: process.env.HARDKAS_ROOT || process.cwd() });
    c.set("sdk", sdk);
    await next();
  } catch (e: unknown) {
    return c.json(
      {
        ok: false,
        error: {
          code: "HARDKAS_DEV_ERROR",
          message: "Failed to initialize HardKAS SDK: " + ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e))
        }
      },
      500
    );
  }
});

dappTxRoutes.post("/plan", async (c) => {
  const sdk = c.get("sdk");
  try {
    const body = await c.req.json();
    if (!body.from || !body.to || !body.amountSompi) {
      return envelope(c, false, null, {
        code: "BAD_REQUEST",
        message: "Missing from, to, or amountSompi"
      });
    }

    // BETA-FIX: the field is in sompi and goes as a bigint — tx.plan reads a string (and a number) as KAS (L1-11), so
    // passing it through planned 10^8 times the amount; and a JSON number past 2^53 - 1 is refused, never rounded
    const amount = exactSompiOf(body.amountSompi);
    if (amount === undefined) {
      return envelope(c, false, null, { code: "BAD_REQUEST", message: AMOUNT_SOMPI_RULE });
    }

    const plan = await sdk.tx.plan({
      from: body.from,
      to: body.to,
      amount,
      ...(body.feeRate ? { feeRate: BigInt(body.feeRate) } : {})
    });

    return envelope(c, true, plan);
  } catch (e: unknown) {
    return envelope(c, false, null, { code: "HARDKAS_DEV_ERROR", message: ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) });
  }
});

dappTxRoutes.post("/sign", async (c) => {
  const sdk = c.get("sdk");
  try {
    const body = await c.req.json();
    if (!body.planId && !body.plan) {
      return envelope(c, false, null, {
        code: "BAD_REQUEST",
        message: "Missing planId or plan artifact"
      });
    }

    // P35: mainnet by any spelling or alias, not only the literal "mainnet"
    if (isMainnetDevServerNetwork(String(sdk.network), sdk.sdkConfig)) {
      return envelope(c, false, null, {
        code: "HTTP_SIGNING_NOT_ALLOWED",
        message:
          "Signing transactions on mainnet via HTTP Dev Server is strictly prohibited for security reasons."
      });
    }
    // ESCALÓN 4 · P38: this route signs with the server's own accounts for an HTTP client — the same server decision as
    // the auto-signed send (off by default; HARDKAS_DEV_SERVER_AUTOSIGN=1 on the simulated ledger or a local simnet only)
    if (!serverAllowsDevAutoSign(String(sdk.network), process.env, sdk.sdkConfig)) {
      return envelope(c, false, null, autoSignRefusal(String(sdk.network)));
    }

    let planArtifact = body.plan;
    if (body.planId && !planArtifact) {
      // Find the plan in artifacts
      const artifacts = await getQueryBackend().findArtifacts();
      planArtifact = artifacts.find(
        (a) => a.artifactId === body.planId || a.payload?.id === body.planId
      )?.payload;
      if (!planArtifact) throw new Error("Plan not found");
    }

    // P38: the plan a client hands in is signed only when it is itself for a local world — every network it names (its
    // own and its execution's) passes the same decision, mainnet in any spelling included (P35)
    const planNetworks = [planArtifact?.networkId, planArtifact?.execution?.network].filter(
      (n: unknown): n is string => typeof n === "string" && n.trim() !== ""
    );
    if (planNetworks.some((n) => isMainnetDevServerNetwork(n, sdk.sdkConfig))) {
      return envelope(c, false, null, {
        code: "HTTP_SIGNING_NOT_ALLOWED",
        message: "Signing transactions on mainnet via HTTP Dev Server is strictly prohibited for security reasons."
      });
    }
    const foreign = planNetworks.find((n) => !serverAllowsDevAutoSign(n, process.env, sdk.sdkConfig));
    if (foreign !== undefined) {
      return envelope(c, false, null, autoSignRefusal(foreign));
    }

    // PLAN-AUTHORSHIP-1: a plan a client hands in was not made by this user here, by definition; the dev server signs one
    // only for a local world (P38 above), as it did before — the record protects plans that reach a network of value
    const signed = await sdk.tx.sign(planArtifact, body.account, { allowForeignPlan: true });
    const response = envelope(c, true, signed);
    // Note: The envelope doesn't directly expose adding warnings dynamically after creation,
    // but the meta property indicates it's simulated/developer mode.
    return response;
  } catch (e: unknown) {
    return envelope(c, false, null, { code: "HARDKAS_DEV_ERROR", message: ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) });
  }
});

dappTxRoutes.post("/send", async (c) => {
  const sdk = c.get("sdk");
  let body: any;
  try {
    body = await c.req.json();
  } catch (e: unknown) {
    return envelope(c, false, null, { code: "HARDKAS_DEV_ERROR", message: ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) });
  }

  // P0-TX-SAFETY-1A: decided before anything is planned, signed or sent (send-guard.ts), per workspace
  const network = String(sdk.network);
  const broadcasts = network !== "simulated";
  const guard = sendGuardFor(sdk.cwd || process.env.HARDKAS_ROOT || process.cwd());
  const admission = guard.admit(body, network, broadcasts);
  if (admission.kind === "replay") {
    return c.json(admission.answer.body as any, admission.answer.status as any);
  }
  // TX-SEND-STAGE-1: every answer of this route says what THIS request did (`outcome`): "not-sent" for a refusal before
  // anything was handed to sdk.tx.send (nothing of this request reached a node)
  if (admission.kind === "refuse") {
    return envelope(c, false, null, {
      code: admission.code,
      message: admission.message,
      outcome: "not-sent",
      ...(admission.txId ? { txId: admission.txId } : {})
    });
  }

  let planArtifact, signedArtifact, receiptArtifact;
  let artifacts = [];
  let broadcastStarted = false;
  // TX-SEND-STAGE-1: sdk.tx.send returned (whatever fails after that follows a send whose outcome the receipt holds)
  let sendReturned = false;
  const begun = guard.begin(body, network, broadcasts);
  if (!begun.ok) {
    const r = begun.refusal as { code: string; message: string };
    return envelope(c, false, null, { code: r.code, message: r.message, outcome: "not-sent" });
  }
  const pending = begun.pending;
  try {
    if (body.from && body.to && body.amountSompi) {
      if (!body.allowDevAutoSign) {
        guard.abandon(pending);
        return envelope(c, false, null, {
          code: "DEV_AUTOSIGN_NOT_ALLOWED",
          message:
            "Explicit allowDevAutoSign: true is required for dev-server auto-signing",
          outcome: "not-sent"
        });
      }
      // P35: mainnet by any spelling or alias, not only the literal "mainnet"
      if (isMainnetDevServerNetwork(network, sdk.sdkConfig)) {
        guard.abandon(pending);
        return envelope(c, false, null, {
          code: "DEV_AUTOSIGN_NOT_ALLOWED",
          message: "Auto-signing on mainnet is strictly prohibited",
          outcome: "not-sent"
        });
      }
      // ESCALÓN 4 · P38: off by default; the server's operator opens it on the simulated ledger or a local simnet only
      if (!serverAllowsDevAutoSign(network, process.env, sdk.sdkConfig)) {
        guard.abandon(pending);
        return envelope(c, false, null, { ...autoSignRefusal(network), outcome: "not-sent" });
      }
      // the amount field is in sompi, and tx.plan reads a string as KAS (L1-11): it goes as a bigint, read exactly (a JSON
      // number past 2^53 - 1 is refused, never rounded)
      const amount = exactSompiOf(body.amountSompi);
      if (amount === undefined) {
        guard.abandon(pending);
        return envelope(c, false, null, { code: "BAD_REQUEST", message: AMOUNT_SOMPI_RULE, outcome: "not-sent" });
      }

      // 1. Plan
      planArtifact = await sdk.tx.plan({
        from: body.from,
        to: body.to,
        amount,
        ...(body.feeRate ? { feeRate: BigInt(body.feeRate) } : {})
      });
      artifacts.push(planArtifact);

      // 2. Sign
      signedArtifact = await sdk.tx.sign(planArtifact, body.from);
      artifacts.push(signedArtifact);
    } else if (body.signedTxId || body.signedTx) {
      signedArtifact = body.signedTx;
      if (body.signedTxId && !signedArtifact) {
        const queryBackend = await getQueryBackend().findArtifacts();
        signedArtifact = queryBackend.find(
          (a) =>
            a.artifactId === body.signedTxId || a.payload?.signedId === body.signedTxId
        )?.payload;
        if (!signedArtifact) throw new Error("Signed transaction not found");
      }
    } else {
      guard.abandon(pending);
      return envelope(c, false, null, {
        code: "BAD_REQUEST",
        message: "Missing signedTxId OR from/to/amountSompi with allowDevAutoSign",
        outcome: "not-sent"
      });
    }

    // 3. Simulate or Send
    let result;
    const simulated = !broadcasts;
    // P0-TX-SAFETY-1A: the txId is on record BEFORE the broadcast; if it cannot be recorded, nothing is broadcast
    const sendingTxId = typeof (signedArtifact as any)?.txId === "string" ? (signedArtifact as any).txId : undefined;
    // MAINNET-ONE-DOOR-1: the dev server does not ask the mainnet question itself. A mainnet send goes to sdk.tx.send in
    // its terminal mode, which checks the plan, its authorship, the inputs at the node and their keys first, then asks the
    // person at the console of the computer this server runs on, for that exact transaction, and sends it through the
    // one door. Nothing in the request confirms it (`mainnetConfirmed` is not read: whoever can POST here can set it).
    // A refusal there comes back with its code (NOT_SENT_CODES: nothing was sent).
    const mainnetSend =
      !simulated &&
      [network, (signedArtifact as any)?.networkId, (signedArtifact as any)?.execution?.network].some(
        (n) => typeof n === "string" && isMainnetDevServerNetwork(n, sdk.sdkConfig)
      );
    if (!simulated && !guard.signed(pending, sendingTxId ?? "unknown")) {
      guard.abandon(pending);
      return envelope(c, false, null, {
        code: "SEND_GUARD_UNAVAILABLE",
        message: "The send could not be recorded before the broadcast; nothing was sent. Sends stay refused until the send-guard log is repaired.",
        outcome: "not-sent"
      });
    }
    broadcastStarted = !simulated;
    if (simulated) {
      result = await sdk.tx.simulate(signedArtifact);
    } else {
      result = await sdk.tx.send(signedArtifact, mainnetSend ? { confirm: "terminal" } : {});
      sendReturned = true;
    }

    receiptArtifact = result.receipt;
    artifacts.push(receiptArtifact);

    // P0-TX-SAFETY-1A: what the submit call's recorded result establishes (accepted / rejected / unknown), never a
    // consensus state. An unknown outcome is said so: the node may have the transaction, so it is not a failure to retry.
    // TX-SEND-STAGE-1: a send that found this very transaction already submitted and held by the node sent nothing now
    // ("already-submitted": not a new submission, and not to be paid again)
    const alreadySubmitted = !simulated && (result as any)?.alreadySubmitted === true;
    const outcome = simulated ? "executed" : alreadySubmitted ? "already-submitted" : submitOutcomeOf((receiptArtifact as any)?.submitResult);
    const txId = (receiptArtifact as any)?.txId ?? (signedArtifact as any)?.txId;
    const warnings =
      outcome === "unknown"
        ? [
            `The submit call for transaction ${txId} got no answer: the node may have it. Do not pay again; observe it ` +
              "(GET /api/tx/receipt/<txId>, `hardkas tx wait <txId>`)."
          ]
        : outcome === "already-submitted"
          ? [
              `Transaction ${txId} was not sent again: this workspace already recorded its submission and the node holds it. ` +
                "Do not pay again; observe it (GET /api/tx/receipt/<txId>, `hardkas tx wait <txId>`)."
            ]
          : [];

    const data = {
      plan: planArtifact,
      signed: signedArtifact,
      receipt: receiptArtifact,
      artifacts,
      outcome,
      ...(idempotencyKeyOf(body) ? { idempotencyKey: idempotencyKeyOf(body) } : {}),
      warnings,
      explanation: { available: true, artifactId: receiptArtifact.txId }
    };

    const response = envelope(c, true, data);
    guard.finish(pending, outcome as any, typeof txId === "string" ? txId : undefined, { status: response.status, body: await response.clone().json() });
    return response;
  } catch (e: unknown) {
    // TX-SEND-STAGE-1: the error's fields are read once, safely (one that cannot be read has no code: unknown below)
    const { code, message } = sendErrorFacts(e);
    // Before sdk.tx.send (or simulate) was called nothing of this request can have reached a node (planning, signing and
    // the guard's record send nothing): nothing to remember, the payment is free.
    if (!broadcastStarted) {
      guard.abandon(pending);
      return envelope(c, false, null, { code: code && NOT_SENT_CODES.has(code) ? code : "HARDKAS_DEV_ERROR", message, outcome: "not-sent" });
    }
    // P0-TX-SAFETY-1A → TX-SEND-STAGE-1: the four outcomes (send-guard.ts classifySendFailure). Where the SDK says the
    // send stood decides first: after its submit call started, only the node's own refusal is "rejected", and any other
    // error is unknown whatever its code; before it, ALREADY_SUBMITTED is "already-submitted" and only a code that a
    // refusal before the submit carries is "not-sent". Everything else is unknown: recorded, so that the same payment is
    // not planned and signed again.
    const stage = sendFailureStageOf(e);
    const kind = classifySendFailure({ code, stage, sendReturned });
    const txId = typeof (signedArtifact as any)?.txId === "string" ? (signedArtifact as any).txId : undefined;
    const facts = { stage, ...(code ? { sdkCode: code } : {}), ...(txId ? { txId } : {}) };
    if (kind === "not-sent") {
      guard.abandon(pending);
      return envelope(c, false, null, { code, message, outcome: "not-sent", ...facts });
    }
    const answer =
      kind === "rejected"
        ? {
            code: "TX_SUBMISSION_REJECTED",
            message: `The node rejected transaction ${txId ?? "(unknown txId)"} (${message}): it does not hold it. Nothing else was sent.`,
            outcome: "rejected"
          }
        : kind === "already-submitted"
          ? {
              code: "ALREADY_SUBMITTED",
              message:
                `Transaction ${txId ?? "(unknown txId)"} was not sent again: the node already holds it (${message}). Do not pay ` +
                "again; observe it (GET /api/tx/receipt/<txId>, `hardkas tx wait <txId>`).",
              outcome: "already-submitted"
            }
          : {
              code: "TX_SEND_OUTCOME_UNKNOWN",
              message:
                (stage === "before-submit" && !sendReturned
                  ? `The send of transaction ${txId ?? "(unknown txId)"} was refused before its submit call (${message}), but the ` +
                    "refusal does not show that the payment was not made: "
                  : `The send of transaction ${txId ?? "(unknown txId)"} failed after the broadcast may have started (${message}): `) +
                "the node may have it. Do not pay again; observe it (GET /api/tx/receipt/<txId>, `hardkas tx wait <txId>`).",
              outcome: "unknown"
            };
    const response = envelope(c, false, null, {
      ...answer,
      ...facts,
      ...(idempotencyKeyOf(body) ? { idempotencyKey: idempotencyKeyOf(body) } : {})
    });
    guard.finish(pending, kind === "rejected" ? "rejected" : kind === "already-submitted" ? "already-submitted" : "unknown", txId, {
      status: response.status,
      body: await response.clone().json()
    });
    return response;
  }
});

dappTxRoutes.get("/receipt/:id", async (c) => {
  const sdk = c.get("sdk");
  try {
    const id = c.req.param("id");
    const artifacts = await getQueryBackend().findArtifacts({ schema: "TxReceipt.v1" });
    const receipt = artifacts.find(
      (a) => a.artifactId === id || a.payload?.txId === id
    )?.payload;

    if (!receipt) {
      return envelope(c, false, null, {
        code: "NOT_FOUND",
        message: "Receipt not found"
      });
    }

    return envelope(c, true, receipt);
  } catch (e: unknown) {
    return envelope(c, false, null, { code: "HARDKAS_DEV_ERROR", message: ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) });
  }
});
