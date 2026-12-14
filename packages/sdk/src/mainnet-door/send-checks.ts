import { HardkasError, MAINNET_CONFIRMATION_REQUIRED, canonicalSompiOf, isMainnetRunReadOnly, scriptPublicKeyToAddress } from "@hardkas/core";
import { expectedScriptPublicKeyHex } from "@hardkas/artifacts";
import type { MainnetReviewOutput } from "./question.js";

/*
 * MAINNET-ONE-DOOR-1 · the parts of a mainnet send that are decided before anything is read from the node: what the
 * caller asked for, whether this process has a console to ask at, a copy of the signed artifact nothing else holds, and
 * the outputs as the review shows them. Internal to the SDK. The code `hardkas run` and `hardkas task` start is under
 * the read-only rule of @hardkas/core (isMainnetRunReadOnly: decision 3, and P3b confirmed by the owner); it only adds
 * refusals and is no boundary.
 */

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/**
 * A deep-frozen plain copy of a signed artifact (JSON data), read once: getters run once, and nothing the caller still
 * holds can change what is checked, shown and sent afterwards. Throws MAINNET_SEND_ARTIFACT_UNREADABLE (nothing sent).
 */
export function frozenSignedArtifactCopy<T>(signed: T): T {
  let copy: T;
  try {
    const text = JSON.stringify(signed);
    if (typeof text !== "string") throw new Error("it is not JSON data");
    copy = JSON.parse(text) as T;
  } catch (e) {
    throw new HardkasError(
      "MAINNET_SEND_ARTIFACT_UNREADABLE",
      `Refusing to broadcast on mainnet: the signed artifact cannot be read as plain JSON data (${e instanceof Error ? e.message : String(e)}). Nothing was sent or recorded.`
    );
  }
  return deepFreeze(copy);
}

/** A deep-frozen value (the transaction read once into plain data). */
export function frozen<T>(value: T): T {
  return deepFreeze(value);
}

/**
 * What a mainnet send must ask for: `confirm: "terminal"` (the person at this computer's console confirms this exact
 * transaction) and the preflight (it cannot be turned off). MAINNET_CONFIRMATION_REQUIRED / MAINNET_PREFLIGHT_REQUIRED.
 */
export function assertMainnetSendOptions(options: { confirm?: unknown; preflight?: unknown }, txId: string): void {
  if (options.confirm !== "terminal") {
    throw new HardkasError(
      MAINNET_CONFIRMATION_REQUIRED,
      `Refusing to broadcast transaction ${txId} on mainnet: a mainnet send asks the person at this computer's console to confirm that exact ` +
        "transaction, and only when its caller asks for it (`confirm: \"terminal\"`; `hardkas tx send` does). `send` never asks by itself, so " +
        "code written for a testnet does not pay on mainnet because a person happens to be at the console. Nothing was sent or recorded.",
      { metadata: { txId, reason: "not_asked" } }
    );
  }
  if (options.preflight === false) {
    throw new HardkasError(
      "MAINNET_PREFLIGHT_REQUIRED",
      `Refusing to broadcast transaction ${txId} on mainnet: the preflight (every input read at the node, unspent, as the plan states it, and every ` +
        "signature verified) is part of every mainnet send and cannot be turned off. Nothing was sent or recorded.",
      { metadata: { txId } }
    );
  }
}

/**
 * Before anything is read from the node: a mainnet send needs a console to ask at (checked here on the process's stdin,
 * so a pipe, a CI job or a service fails at once rather than when the question would wait), and is never made in a
 * process under the read-only rule of `hardkas run` and `hardkas task` (its mark or MAINNET_RUN_READ_ONLY_ENV; the send's
 * switch check refuses it first, this is the door's own). MAINNET_CONFIRMATION_REQUIRED / MAINNET_RUN_READ_ONLY (nothing sent).
 */
export function assertMainnetConsoleReachable(txId: string): void {
  if (isMainnetRunReadOnly()) {
    throw new HardkasError(
      "MAINNET_RUN_READ_ONLY",
      `Refusing to broadcast transaction ${txId} on mainnet: the code \`hardkas run\` and \`hardkas task\` run reads mainnet only. Send it with ` +
        "`hardkas tx send <signed.json>`. Nothing was sent or recorded.",
      { metadata: { txId } }
    );
  }
  if (process.stdin?.isTTY !== true) {
    throw new HardkasError(
      MAINNET_CONFIRMATION_REQUIRED,
      `Refusing to broadcast transaction ${txId} on mainnet: it needs a person at this computer's console, and this process's input is not a ` +
        "terminal (a pipe, a CI job, a service). Send it from a terminal with `hardkas tx send <signed.json>`. Nothing was sent or recorded.",
      { metadata: { txId, reason: "no_terminal" } }
    );
  }
}

/**
 * The two HardKAS routes that put a mainnet plan in front of a person and run the same plan checks on it (R-14): the
 * send (`tx.send`) and the wallet route (`tx.checkMainnetWalletPlan`: `hardkas pskt export`, `pskt sign
 * --external-signed`).
 */
export type MainnetPlanRoute = "send" | "wallet";

/** How a refusal on each route begins and ends. */
export function mainnetRouteWords(route: MainnetPlanRoute): { readonly refusing: string; readonly nothing: string } {
  return route === "send"
    ? { refusing: "Refusing to broadcast on mainnet", nothing: "Nothing was sent or recorded." }
    : { refusing: "Refusing to hand this mainnet plan to a wallet", nothing: "Nothing was exported or imported." };
}

/** A sign-time refusal of a plan check, said as the route's own (same code, reason and metadata). */
export function asMainnetRefusal(e: unknown, route: MainnetPlanRoute): unknown {
  if (!(e instanceof HardkasError)) return e;
  const words = mainnetRouteWords(route);
  const message = String(e.message)
    .replace(/^(?:[A-Z][A-Z0-9_]+: )?Refusing to sign/, words.refusing)
    .replace(/Nothing was signed\.?/g, words.nothing);
  return new HardkasError(e.code, message.replace(/^[A-Z][A-Z0-9_]+: /, ""), { cause: e, ...(e.metadata ? { metadata: e.metadata } : {}) });
}

/**
 * An output's script as the node reads it. A hex string is always its 2-byte big-endian version followed by the script:
 * the node's JSON form, kaspa-wasm's `serializeToObject()` and the PSKB all write it so, and a string that happens to look
 * like a bare standard script is not guessed to be one (it would show an address the node does not pay). An object names
 * both. Undefined when it cannot be read.
 */
function scriptOf(spk: unknown): { readonly version: number; readonly script: string } | undefined {
  if (typeof spk === "string") {
    const s = spk.toLowerCase();
    if (!/^(?:[0-9a-f]{2}){3,}$/.test(s)) return undefined;
    return { version: parseInt(s.slice(0, 4), 16), script: s.slice(4) };
  }
  if (spk !== null && typeof spk === "object") {
    const o = spk as { version?: unknown; script?: unknown; scriptPublicKey?: unknown };
    const version = o.version === undefined || o.version === null ? 0 : Number(o.version);
    const script = String(o.script ?? o.scriptPublicKey ?? "").toLowerCase();
    if (!Number.isInteger(version) || version < 0 || version > 0xffff || !/^(?:[0-9a-f]{2})+$/.test(script)) return undefined;
    return { version, script };
  }
  return undefined;
}

/**
 * The outputs of the transaction (its plain data, read once) as the review shows them: amount and destination from the
 * transaction itself, the role from the plan it was checked against (SIGNED_PLAN_MISMATCH already holds: its outputs
 * in order, then the change). A role is shown only for what this transaction pays as the node reads it (R1-1): output n
 * is payment n when it pays the plan's amount to the version 0 script the plan's address denotes, and the output after
 * the payments is the change when it pays the change's amount to the change address's script. An output the plan does
 * not account for so refuses (MAINNET_REVIEW_UNREADABLE).
 */
export function reviewOutputsOf(plainTransaction: Record<string, unknown>, plan: any, route: MainnetPlanRoute = "send"): MainnetReviewOutput[] {
  const outputs = Array.isArray(plainTransaction.outputs) ? (plainTransaction.outputs as any[]) : [];
  const planned: any[] = Array.isArray(plan?.outputs) ? plan.outputs : [];
  const changeSompi = plan?.change ? canonicalSompiOf(plan.change.amountSompi) : undefined;
  const words = mainnetRouteWords(route);
  const unreadable = (why: string) =>
    new HardkasError("MAINNET_REVIEW_UNREADABLE", `${words.refusing}: the transaction cannot be shown for review (${why}). ${words.nothing}`);
  if (outputs.length === 0) throw unreadable("it has no outputs");
  return outputs.map((o, i) => {
    // an amount is an unsigned 64-bit integer, written canonically (a bigint, a safe integer or its decimal text)
    const raw = o?.value ?? o?.amount;
    const amountSompi = canonicalSompiOf(raw);
    if (amountSompi === undefined) {
      const negative = (typeof raw === "bigint" && raw < 0n) || (typeof raw === "number" && raw < 0) || (typeof raw === "string" && /^-\d/.test(raw));
      throw unreadable(`the amount of output ${i + 1} ${negative ? "is negative" : "cannot be read"}`);
    }
    if (o?.covenant !== undefined && o?.covenant !== null) throw unreadable(`output ${i + 1} binds a covenant`);
    const spk = scriptOf(o?.scriptPublicKey);
    if (spk === undefined) throw unreadable(`the script of output ${i + 1} cannot be read`);
    let destination: string | undefined;
    try {
      destination = scriptPublicKeyToAddress(spk, "mainnet");
    } catch {
      destination = undefined;
    }
    destination ??= `script ${spk.version.toString(16).padStart(4, "0")}${spk.script} (not a standard address)`;
    const paysScriptOf = (address: unknown): boolean => {
      const want = typeof address === "string" ? expectedScriptPublicKeyHex(address) : undefined;
      return want !== undefined && spk.version === 0 && spk.script === want;
    };
    if (i < planned.length) {
      if (canonicalSompiOf(planned[i]?.amountSompi) !== amountSompi || !paysScriptOf(planned[i]?.address)) {
        throw unreadable(`output ${i + 1} is not the plan's payment ${i + 1}`);
      }
      return { amountSompi, destination, role: "payment" as const };
    }
    if (i === planned.length && changeSompi !== undefined && changeSompi === amountSompi && paysScriptOf(plan.change.address)) {
      return { amountSompi, destination, role: "change" as const };
    }
    throw unreadable(`output ${i + 1} is neither one of the plan's payments nor its change`);
  });
}
