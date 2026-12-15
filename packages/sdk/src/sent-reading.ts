import { canonicalSompiOf } from "@hardkas/core";
import { expectedScriptPublicKeyHex, parseSignedTransactionPayload } from "@hardkas/artifacts";
import { lockTimeOfPayload, planLockTimeValue } from "@hardkas/tx-builder";

/*
 * R1-1 (review of MAINNET-ONE-DOOR-1, 2026-12-06) · one transaction, one reading. A send checks a signed payload with
 * HardKAS's artifact reader (`parseSignedTransactionPayload`: the plan check, the fee and its limit, the preflight's
 * inputs, the node check), and every HardKAS client sends what the official conversion makes of the same payload
 * (`toOfficialTransaction`; on mainnet, the copy the door sends). The two take keys and envelopes in different orders —
 * `value` before `amount`, `script` before `scriptPublicKey`, `transaction_id` before `txId`, a `tx`/`inner` envelope
 * before the fields around it — so a payload that states two things passed the checks as one transaction and went out
 * as another. The transaction as it would be sent is therefore checked as well, read as the node reads it: a script
 * public key string is its 2-byte version followed by the script. Internal to the SDK.
 */

/** A script public key as the node reads it: a hex string is "<2-byte big-endian version><script>". */
function nodeScriptOf(spk: unknown): { readonly version: number; readonly script: string } | undefined {
  if (typeof spk === "string") {
    const s = spk.toLowerCase();
    if (!/^(?:[0-9a-f]{2}){2,}$/.test(s)) return undefined;
    return { version: parseInt(s.slice(0, 4), 16), script: s.slice(4) };
  }
  if (spk !== null && typeof spk === "object") {
    const o = spk as { version?: unknown; script?: unknown };
    const version = Number(o.version ?? 0);
    const script = typeof o.script === "string" ? o.script.toLowerCase() : "";
    if (!Number.isInteger(version) || version < 0 || version > 0xffff || !/^(?:[0-9a-f]{2})*$/.test(script)) return undefined;
    return { version, script };
  }
  return undefined;
}

function bigOf(value: unknown): bigint | undefined {
  try {
    return typeof value === "bigint" ? value : value === undefined || value === null ? 0n : BigInt(value as string | number);
  } catch {
    return undefined;
  }
}

/**
 * Why the transaction as it would be sent (`sent`: the official reading of the payload, plain data) is not the one the
 * plan authorized and the send's checks read (`rawTransaction`, the same payload as the artifact reader reads it), or
 * undefined when it is:
 *  - its inputs are the ones the checks read (which are the plan's, one for one), in the same order and with the same
 *    sequences, and its lock time is the plan's;
 *  - its version is the one the send decided its route with (`version`);
 *  - its outputs are the plan's payments, then its change: the same amounts, no covenant binding, and each paying the
 *    version 0 script the plan's address denotes.
 * `strict` (mainnet): every destination must be a standard Kaspa address, and the fields a payment plan never states
 * are the ones of a payment as HardKAS builds it (A18-3: no payload, native subnetwork, no gas, sequence 0, one signature
 * operation and no compute budget per input). Otherwise a destination that is not one (a
 * simulator identity) keeps the artifact reader's comparison by address, as before. Pure.
 */
export function sentTransactionMismatch(
  sent: Record<string, unknown>,
  plan: any,
  rawTransaction: unknown,
  options: { readonly version: number; readonly strict: boolean }
): string | undefined {
  const checked = parseSignedTransactionPayload(rawTransaction);
  if (!checked.ok) return `the payload the checks read cannot be read (${checked.reason})`;
  const inputs: any[] = Array.isArray(sent.inputs) ? (sent.inputs as any[]) : [];
  const outputs: any[] = Array.isArray(sent.outputs) ? (sent.outputs as any[]) : [];

  const sentVersion = Number(sent.version ?? 0);
  if (sentVersion !== options.version) return `it is a version ${sentVersion} transaction, and the checks read version ${options.version}`;

  if (inputs.length !== checked.inputs.length) return `it spends ${inputs.length} input(s), and the checks read ${checked.inputs.length}`;
  const carried = lockTimeOfPayload(rawTransaction);
  for (let i = 0; i < inputs.length; i++) {
    const po = inputs[i]?.previousOutpoint;
    const key = `${String(po?.transactionId)}:${Number(po?.index)}`;
    if (key !== checked.inputs[i]) return `input ${i + 1} spends ${key}, and the checks read ${checked.inputs[i]}`;
    const sequence = bigOf(inputs[i]?.sequence);
    if (!carried || sequence === undefined || sequence !== carried.sequences[i]) return `input ${i + 1} carries another sequence than the checks read`;
  }
  let authorizedLockTime: bigint;
  try {
    authorizedLockTime = planLockTimeValue(plan);
  } catch (e) {
    return `the plan's lock time is not valid (${e instanceof Error ? e.message : String(e)})`;
  }
  const lockTime = bigOf(sent.lockTime);
  if (lockTime === undefined || lockTime !== authorizedLockTime) return `its lock time is ${String(sent.lockTime)}, and the plan authorizes ${authorizedLockTime}`;

  // A18-3 (audit of 2026-12-12): what a payment plan never states and the question never shows is held to the one form
  // HardKAS builds a version 0 payment in and hands a wallet on mainnet (wallet-transaction.ts refuses the same before a
  // wallet is asked): no payload, the native subnetwork, no gas, and on every input sequence 0, one signature operation
  // and no compute budget. A signature commits to all of them, so the payer signed them; nothing told the person at the
  // console. Mainnet only (`strict`): elsewhere a multisig or a script spend sent with its plan keeps its own counts.
  if (options.strict) {
    const subnetwork = String(sent.subnetworkId ?? "").toLowerCase();
    if (!/^0{40}$/.test(subnetwork)) return `its subnetwork is ${subnetwork || "missing"}, not the native one, a payment's`;
    const gas = bigOf(sent.gas);
    if (gas !== 0n) return `it states gas ${String(sent.gas)}; a payment states none`;
    const payload = typeof sent.payload === "string" ? sent.payload : sent.payload === undefined || sent.payload === null ? "" : undefined;
    if (payload !== "") {
      return payload === undefined
        ? "its payload cannot be read; a payment plan authorizes none"
        : `it carries a payload of ${Math.ceil(payload.length / 2)} byte(s), which a payment plan never authorizes and the confirmation does not show`;
    }
    for (let i = 0; i < inputs.length; i++) {
      if (bigOf(inputs[i]?.sequence) !== 0n) return `input ${i + 1} states sequence ${String(inputs[i]?.sequence)}; a payment as HardKAS builds it states 0`;
      if (Number(inputs[i]?.sigOpCount) !== 1) return `input ${i + 1} declares ${String(inputs[i]?.sigOpCount)} signature operation(s), not the one of a P2PK payment`;
      const budget = inputs[i]?.computeBudget;
      if (budget !== undefined && budget !== null && Number(budget) !== 0) return `input ${i + 1} states compute budget ${String(budget)}; a payment states none`;
    }
  }

  const expected: Array<{ readonly role: string; readonly address: string; readonly amount: bigint | undefined }> = [
    ...(Array.isArray(plan?.outputs) ? (plan.outputs as any[]) : []).map((o, i) => ({ role: `output ${i + 1}`, address: String(o?.address ?? ""), amount: canonicalSompiOf(o?.amountSompi) })),
    ...(plan?.change ? [{ role: "the change", address: String(plan.change.address ?? ""), amount: canonicalSompiOf(plan.change.amountSompi) }] : [])
  ];
  if (outputs.length !== expected.length) return `it has ${outputs.length} output(s), and the plan authorizes ${expected.length}`;
  for (let i = 0; i < expected.length; i++) {
    const want = expected[i]!;
    const o = outputs[i];
    if (o?.covenant !== undefined && o?.covenant !== null) return `${want.role} binds a covenant, which a payment plan never authorizes`;
    const amount = bigOf(o?.value);
    if (want.amount === undefined) return `${want.role}: the plan's amount is not a canonical sompi amount`;
    if (amount === undefined || amount !== want.amount) return `${want.role} pays ${String(o?.value)} sompi, and the plan authorizes ${want.amount}`;
    const wantScript = expectedScriptPublicKeyHex(want.address);
    if (wantScript === undefined) {
      if (options.strict) return `${want.role}: the plan's destination ${want.address} is not a standard Kaspa address`;
      continue;
    }
    const spk = nodeScriptOf(o?.scriptPublicKey);
    if (spk === undefined || spk.version !== 0 || spk.script !== wantScript) return `${want.role} pays another script than the plan's ${want.address}`;
  }
  return undefined;
}
