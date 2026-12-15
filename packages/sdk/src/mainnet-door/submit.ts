import { HardkasError, assertMainnetTransactionsDisabled, assertSecureEndpointTransport, redactUrlCredentials } from "@hardkas/core";
import {
  RpcRequestNotSentError,
  RpcSubmitOutcomeUnknownError,
  acceptedTxIdOf,
  canonicalNetworkId,
  classifySubmitFailure,
  decideBroadcastIdentity,
  markRequestNotSent,
  toWrpcUrl,
  typedOfficialFailure
} from "@hardkas/kaspa-rpc";
import { doorClientFor, type DoorClient } from "./door-client.js";
import { payloadDigestOf, redeemMainnetSendApproval, type MainnetSendApproval } from "./question.js";
import { MAINNET_DOOR_CONNECT_TIMEOUT_MS, MAINNET_DOOR_REQUEST_TIMEOUT_MS } from "./limits.js";

/** The endpoint an approval names for a send to `url`: its wRPC form, without credentials. */
export function doorEndpointOf(url: string): string {
  return redactUrlCredentials(toWrpcUrl(url));
}

/*
 * MAINNET-ONE-DOOR-1 · the one place HardKAS puts a transaction on mainnet. Internal to the SDK (not exported from the
 * package); `tx.send` calls it once every check has passed and the person approved this exact transaction. It opens its
 * own connection (one official kaspa-wasm RpcClient for this one submit — HardKAS's RPC clients refuse every mainnet
 * submit), asks the node who it is on THAT connection right before the submit (mainnet, synced, the network the
 * approval names), redeems the approval against exactly what it is about to send, submits once, and always releases the
 * connection. Never retried, never sent to another node.
 *
 * Failures keep their meaning (TX-SEND-BLOCKED-OUTCOME-1, RPC-SUBMIT-SAFETY-1): anything before the submit call is
 * MARKED not sent; a timeout or a connection lost after it is an unknown outcome naming the txId; the node's own answer
 * is typed as the session types it.
 */

export interface MainnetDoorSubmit {
  /** The endpoint of the instance's client (what the submission records), with its credentials: it is connected to. */
  readonly url: string;
  readonly allowInsecureTransport: boolean;
  /** The transaction read once from the frozen signed artifact (toPlainOfficialTransaction): exactly what is sent. */
  readonly plainTransaction: Record<string, unknown>;
  readonly txId: string;
  readonly planContentHash: string;
  readonly approval: MainnetSendApproval;
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const notSent = (e: unknown): unknown => markRequestNotSent(e);

/** Submits `args.plainTransaction` to mainnet, once; resolves only when the node's answer names `args.txId`. */
export async function submitThroughMainnetDoor(args: MainnetDoorSubmit): Promise<{ accepted: true; transactionId: string }> {
  const wsUrl = toWrpcUrl(args.url);
  const endpoint = redactUrlCredentials(wsUrl);
  // What leaves is a copy of the frozen data, made now; the approval is redeemed against exactly that copy.
  const sending = structuredClone(args.plainTransaction);
  try {
    // the switches, once more at the door (MAINNET_BROADCAST_DISABLED while Phase 2 is off; this build has it on)
    assertMainnetTransactionsDisabled("broadcast", ["mainnet"], "the mainnet send's door");
    redeemMainnetSendApproval(args.approval, {
      txId: args.txId,
      payloadDigest: payloadDigestOf(sending),
      planContentHash: args.planContentHash,
      // the door sends to mainnet only: an approval for any other network is not redeemed
      networkId: "mainnet",
      endpoint
    });
    assertSecureEndpointTransport(wsUrl, { networkId: "mainnet", allowInsecureTransport: args.allowInsecureTransport, context: "Kaspa RPC endpoint" });
  } catch (e) {
    throw notSent(e);
  }
  let client: DoorClient;
  try {
    client = doorClientFor(wsUrl);
  } catch (e) {
    throw notSent(new RpcRequestNotSentError(`submitTransaction was not sent: the mainnet send's connection could not be created (${e instanceof Error ? e.message : String(e)})`, e));
  }
  let lost = false;
  const onDisconnect = () => {
    lost = true;
  };
  try {
    try {
      await withTimeout(
        client.connect({ blockAsyncConnect: true, strategy: "fallback", timeoutDuration: MAINNET_DOOR_CONNECT_TIMEOUT_MS }),
        MAINNET_DOOR_CONNECT_TIMEOUT_MS + 1000,
        () => new Error(`no connection to ${endpoint} within ${MAINNET_DOOR_CONNECT_TIMEOUT_MS} ms`)
      );
      client.addEventListener("disconnect", onDisconnect);
      const ask = (method: "getServerInfo" | "getBlockDagInfo") =>
        withTimeout(Promise.resolve(client[method]({})), MAINNET_DOOR_REQUEST_TIMEOUT_MS, () => new Error(`${method} timed out at ${endpoint}`));
      const server = await ask("getServerInfo");
      const dag = await ask("getBlockDagInfo");
      // the node's two identity answers on THIS connection: both mainnet (decideBroadcastIdentity), the network the
      // approval names, and synced
      const network = decideBroadcastIdentity({
        server: typeof server?.networkId === "string" ? server.networkId : undefined,
        dag: [dag?.network, dag?.networkName, dag?.networkId].find((v) => typeof v === "string" && v.trim() !== ""),
        expected: "mainnet",
        endpoint
      });
      if (canonicalNetworkId(network) !== canonicalNetworkId(args.approval.networkId)) {
        throw new HardkasError("NODE_NETWORK_MISMATCH", `the node at ${endpoint} now says ${network}; the approval is for ${args.approval.networkId}. Nothing was sent.`);
      }
      if (server?.isSynced !== true) {
        throw new HardkasError("NODE_NOT_SYNCED", `the node at ${endpoint} does not say it is synced; a mainnet transaction is sent only to a synced node. Nothing was sent.`);
      }
      if (lost) throw new Error(`the connection to ${endpoint} went away before the submit`);
    } catch (e) {
      throw notSent(e);
    }
    let answer: unknown;
    try {
      answer = await withTimeout(
        Promise.resolve(client.submitTransaction({ transaction: sending, allowOrphan: false })),
        MAINNET_DOOR_REQUEST_TIMEOUT_MS,
        () => new RpcSubmitOutcomeUnknownError({ txId: args.txId, reason: `no answer within ${MAINNET_DOOR_REQUEST_TIMEOUT_MS} ms` })
      );
    } catch (e) {
      throw classifySubmitFailure(typedOfficialFailure(e, "submitTransaction", endpoint), args.txId);
    }
    // RPC-SUBMIT-SAFETY-1 / EXPECTED-TXID-1: accepted only when the answer names this transaction
    return { accepted: true, transactionId: acceptedTxIdOf(answer, args.txId) };
  } finally {
    try {
      client.removeEventListener("disconnect", onDisconnect);
    } catch {
      // nothing registered
    }
    try {
      await client.disconnect();
    } catch {
      // nothing left to release
    }
  }
}
