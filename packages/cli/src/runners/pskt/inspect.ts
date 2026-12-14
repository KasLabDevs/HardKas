import { UI } from "../../ui.js";
import { getOutput } from "../../output.js";
import { loadSession } from "./fs.js";

export async function runPsktInspect(sessionPath: string, options: { json: boolean }) {
  const out = getOutput();
  if (options.json) UI.setJsonMode(true);

  const session = await loadSession(sessionPath);

  const summary = (session as any)?.metadata?.summary;
  if (options.json) {
    out.writeJson({
      sessionId: session.sessionId,
      planId: session.planId,
      networkId: session.networkId,
      schemaVersion: session.schemaVersion,
      revision: session.revision,
      state: session.state,
      runtimeBinding: session.runtimeBinding,
      participants: session.participants,
      requirements: session.requirements,
      attestations: session.attestations,
      payloadHash: session.payload.payloadHash,
      ...(summary ? { summary } : {})
    });
    return;
  }

  UI.header("PSKT Session Metadata");
  UI.logHuman("");
  UI.field("Session ID", session.sessionId);
  UI.field("Plan ID", session.planId);
  UI.field("Network", session.networkId);
  UI.field("State", session.state);
  UI.field("Revision", session.revision);
  // SURFACE-TRUTH-1B (ST-C): the payload is never decoded here, so nothing below can be checked before signing.
  UI.field("Payload", `${session.payload.payloadHash} (not decoded: inputs, outputs and amounts are not shown)`);
  if (summary && typeof summary === "object") {
    UI.logHuman("");
    UI.logHuman("  Transaction Summary:");
    if (summary.from) UI.field("  From", String(summary.from));
    if (summary.to) UI.field("  To", String(summary.to));
    if (summary.amountSompi !== undefined) UI.field("  Amount (sompi)", String(summary.amountSompi));
    if (summary.feeSompi !== undefined) UI.field("  Fee (sompi)", String(summary.feeSompi));
    if (summary.changeSompi !== undefined) UI.field("  Change (sompi)", String(summary.changeSompi));
    if (summary.inputCount !== undefined) UI.field("  Inputs", String(summary.inputCount));
    if (summary.txId) UI.field("  TxId", String(summary.txId));
  }
  UI.logHuman("");
  
  if (session.runtimeBinding) {
    UI.logHuman("  Runtime Binding:");
    UI.field("  Adapter ID", session.runtimeBinding.adapterId);
    UI.field("  Adapter Kind", session.runtimeBinding.adapterKind);
    UI.field("  Provider Version", session.runtimeBinding.providerVersion);
    UI.field("  Capabilities Hash", session.runtimeBinding.capabilitiesHash);
    UI.logHuman("");
  } else {
    UI.logHuman("  Runtime Binding:");
    UI.field("  NONE", "");
    UI.logHuman("");
  }

  UI.logHuman("  Participants:");
  if (session.participants.length === 0) {
    UI.logHuman("  No participants configured.");
  } else {
    for (const p of session.participants) {
      UI.logHuman(`  - ${p.id} (${p.role})`);
    }
  }
}
