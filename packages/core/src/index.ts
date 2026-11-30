import { z } from "zod";
import { Brand } from "./domain-types.js";

export const SOMPI_PER_KAS = 100_000_000n;

export const kaspaNetworkIdSchema = z.enum([
  "mainnet",
  "testnet-10",
  "testnet-11",
  "testnet-12",
  "simnet",
  "simnet-1",
  "devnet",
  "simulated",
  "igra"
]);

export type NetworkId = Brand<z.infer<typeof kaspaNetworkIdSchema>, "NetworkId">;

// getCoinbaseMaturity: from the SDK's network parameters, see network-params.ts.

export function getNetworkPrefix(networkId?: string): string {
  if (!networkId) return "simnet";
  const net = networkId.toLowerCase();
  if (net === "simnet" || net === "simnet-1" || net === "simulated" || net === "kaspasim") return "simnet";
  if (net === "mainnet" || net === "kaspa") return "mainnet";
  if (net.startsWith("testnet") || net === "kaspatest") return "testnet-10";
  if (net === "devnet" || net === "kaspadev") return "devnet";
  return net;
}

export const executionModeSchema = z.enum(["simulator", "localnet", "rpc"]);
export type ExecutionMode = z.infer<typeof executionModeSchema>;

export const executionDomainSchema = z.enum(["kaspa-l1", "evm-l2"]);
export type ExecutionDomain = z.infer<typeof executionDomainSchema>;

export const hardkasExecutionTargetSchema = z.object({
  mode: executionModeSchema,
  domain: executionDomainSchema,
  network: z.string(),
});
export type HardkasExecutionTarget = z.infer<typeof hardkasExecutionTargetSchema>;

export const artifactTypeSchema = z.enum([
  "txPlan",
  "signedTx",
  "txReceipt",
  "txPlan.v2",
  "signedTx.v2",
  "txReceipt.v2",
  "txSubmission.v1",
  "txObservation.v1",
  "txTrace",
  "snapshot.v1",
  "workflow.v1",
  "policy.v1",
  "networkProfile.v1",
  "assumption.v1",
  "migrationReceipt.v1",
  "silver.compile",
  "silver.test",
  "silver.spendPlan",
  "silver.deployPlan",
  "silver.deploy",
  "silver.spendReceipt",
  "silver.deploySimulation",
  "silver.spendSimulation"
]);

export type ArtifactType = z.infer<typeof artifactTypeSchema>;

export const NetworkIdSchema = kaspaNetworkIdSchema;
export const ExecutionModeSchema = executionModeSchema;
export const ArtifactTypeSchema = artifactTypeSchema;

export const hardkasConfigSchema = z.object({
  project: z.object({
    name: z.string().min(1),
    root: z.string().min(1)
  }),
  network: z.object({
    id: kaspaNetworkIdSchema,
    // zod 4's url check stores the URL trimmed and without tabs or newlines; zod 3's (`new URL()` parses it) kept the
    // configured text as written, and so does this one
    rpcUrl: z
      .string()
      .refine((value) => {
        try {
          new URL(value);
          return true;
        } catch {
          return false;
        }
      }, "Invalid url")
      .optional()
  }),
  localnet: z
    .object({
      mode: z.enum(["simulator", "local-node"]).default("simulator"),
      dataDir: z.string().optional()
    })
    // zod 4: `.prefault` parses the default through the object, as zod 3's `.default` did (a fresh object per parse)
    .prefault({ mode: "simulator" })
});

export type HardkasConfig = z.infer<typeof hardkasConfigSchema>;

import { HardkasError } from "./errors.js";
export * from "./errors.js";
export * from "./mainnet-policy.js";
export * from "./fee-guard.js";
export * from "./endpoint-validation.js";
export * from "./node-images.js";
export * from "./node-identity.js";
export * from "./network-identity.js";
export * from "./toolchains.js";
export * from "./bytes-portable.js";
export * from "./kaspa-address-portable.js";
export * from "./kaspa-tx-portable.js";
export * from "./kaspa-wasm-registry.js";
export * from "./kaspa-wasm.js";
export * from "./kaspa-sighash.js";
export * from "./kaspa-covenant-id.js";
export * from "./network-params.js";
export * from "./silverscript.js";
export * from "./silverscript-abi.js";
export * from "./silverscript-state.js";
export * from "./silverscript-covenant.js";
export * from "./silverscript-corpus.js";
export * from "./silverscript-runner.js";
export * from "./silverscript-vm-debugger.js";
export * from "./silverscript-static-analyzer.js";
export * from "./kcc1.js";
export * from "./kcc2.js";
export * from "./kcc20.js";

export function parseHardkasConfig(input: unknown): HardkasConfig {
  const result = hardkasConfigSchema.safeParse(input);

  if (!result.success) {
    throw new HardkasError(
      "CONFIG_INVALID",
      result.error.issues.map((issue) => issue.message).join("; "),
      { cause: result.error }
    );
  }

  return result.data;
}

export * from "./money.js";

export * from "./events.js";
export * from "./domain-types.js";
export * from "./branded.js";
export {
  maskSecrets,
  redactSecret,
  isSecretFieldName,
  isSecretUrlParamName,
  redactUrlCredentials,
  redactUrlCredentialsInText,
  redactSecretFields,
  stripAnsi,
  URL_SECRET_MARKER,
  EXTENDED_PRIVATE_KEY_PATTERN
} from "./security.js";
export * from "./fs.js";
export * from "./corruption.js";
export { task, TaskBuilder, types } from "./tasks.js";
export type { TaskDefinition } from "./tasks.js";
export * from "./plugins.js";
export * from "./provenance.js";
export * from "./lock.js";
export * from "./replay.js";
export * from "./snapshot.js";
export * from "./deterministic.js";
export * from "./retention.js";
export * from "./telemetry.js";
export { TelemetryRotator } from "./retention.js";
export * from "./runtime-context.js";
export * from "./semantics/index.js";
export * from "./append-coordinator.js";
export * from "./migrations.js";

export * from "./registry.js";
export * from "./kaspa-params.js";
export * from "./confirmation-policy.js";
export * from "./pskt.js";
export * from "./pskt-adapter.js";
export * from "./pskt-errors.js";

export * from "./utxo-errors.js";
export * from "./utxo-utils.js";
export * from "./sessions/index.js";

