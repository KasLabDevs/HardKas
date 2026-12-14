import { Hardkas } from "../index.js";
import { resolveObserverBackend } from "./backends.js";
import {
  AddressObservationSnapshot,
  HardkasObserveAddressOptions,
  HardkasObserveWaitOptions,
  HardkasObserveWatchOptions
} from "./types.js";
import { ARTIFACT_SCHEMAS, calculateContentHash, CURRENT_HASH_VERSION, HARDKAS_VERSION } from "@hardkas/artifacts";
import { HardkasError, isMainnetNetworkId } from "@hardkas/core";
import { assertSdkMayConnect } from "../mainnet-lockdown.js";

export class HardkasObserve {
  constructor(private sdk: Hardkas) {}

  /**
   * Fetches a one-shot observation of a Kaspa address (mempool + UTXOs).
   */
  async address(options: HardkasObserveAddressOptions): Promise<AddressObservationSnapshot> {
    const target = options.target || (this.sdk.network as string);
    // MAINNET POLICY: observing an address on mainnet is a mainnet read (watchAddress / waitForAddress too), refused here
    // only while MAINNET_CONNECTIONS_ENABLED is off (on in this build)
    assertSdkMayConnect(this.sdk, "sdk.observe.address", options.target);

    if (options.target !== undefined) {
      // WORKSPACE-AUTHORITY-2 (closeout): an explicit target is resolved by the shared resolver and must be THIS
      // instance's world — an observation of another world through this instance's provider would carry that world's
      // label over data the provider never saw. Another world needs an instance opened on it.
      const { resolveWorkspaceExecution } = await import("@hardkas/config");
      let requested: string;
      try {
        requested = resolveWorkspaceExecution({ config: this.sdk.config.config, network: options.target }).networkId;
      } catch (e: unknown) {
        throw new HardkasError("OBSERVATION_UNKNOWN_TARGET", `Unknown execution target '${options.target}': ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
      if (requested !== (this.sdk.network as string)) {
        throw new HardkasError(
          "OBSERVATION_TARGET_MISMATCH",
          `This instance observes '${this.sdk.network}' (${this.sdk.execution.mode}) through its own provider; an observation of '${options.target}' needs an instance opened on it. Nothing was observed.`
        );
      }
    }

    const allowMainnet = isMainnetNetworkId(target) && this.sdk.policy.allowPublic === true;
    
    try {
      const { validateAddressNetwork } = await import("@hardkas/accounts");
      validateAddressNetwork(options.address, target, allowMainnet);
    } catch (e: any) {
      if (e.message?.includes("Network mismatch")) {
        const error = new Error(`EXECUTION_CONTRACT_MISMATCH: Address ${options.address} is incompatible with target ${target}`);
        (error as any).code = "EXECUTION_CONTRACT_MISMATCH";
        throw error;
      }
      throw e;
    }

    // the instance's own world, through its own provider (the target above equals it)
    const backend = resolveObserverBackend(this.sdk);
    const snapshot = await backend.observeAddress(options.address);

    if (options.produceArtifact) {
      await this.persistArtifact(snapshot);
    }

    return snapshot;
  }

  /**
   * Watches an address for changes using an AsyncIterableIterator.
   */
  async *watchAddress(options: HardkasObserveWatchOptions): AsyncIterableIterator<AddressObservationSnapshot> {
    const pollInterval = options.pollIntervalMs || 1000;
    const policy = options.artifactPolicy || "changes";
    let lastFingerprint: string | undefined = undefined;

    while (true) {
      if (options.signal?.aborted) {
        throw options.signal.reason || new Error("Operation aborted");
      }

      try {
        const snapshot = await this.address({ address: options.address, ...(options.target ? { target: options.target } : {}) });
        
        let shouldProduceArtifact = policy === "all";
        let shouldYield = policy === "all" || policy === "none"; // if none/all, always yield
        
        if (policy === "changes") {
          const fingerprint = this.computeFingerprint(snapshot);
          if (fingerprint !== lastFingerprint) {
            lastFingerprint = fingerprint;
            shouldProduceArtifact = true;
            shouldYield = true;
          }
        }

        if (shouldProduceArtifact) {
          await this.persistArtifact(snapshot);
        }

        if (shouldYield) {
          yield snapshot;
        }

      } catch (err: any) {
        if (err.message?.includes("fetch failed") || err.message?.includes("ECONNREFUSED")) {
          const error = new Error("RPC node is unavailable.");
          (error as any).code = "OBSERVATION_RPC_UNAVAILABLE";
          throw error;
        }
        throw err;
      }

      if (options.signal?.aborted) {
        throw options.signal.reason || new Error("Operation aborted");
      }

      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, pollInterval);
        if (options.signal) {
          const onAbort = () => {
            clearTimeout(timer);
            reject(options.signal?.reason || new Error("Operation aborted"));
          };
          options.signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }
  }

  /**
   * Waits for a specific condition on the address observation to be met.
   */
  async waitForAddress(options: HardkasObserveWaitOptions): Promise<AddressObservationSnapshot> {
    const timeoutMs = options.timeoutMs || 120_000;
    
    // We create our own abort controller to handle timeout
    const controller = new AbortController();
    let parentAbortHandler: (() => void) | undefined;
    
    if (options.signal) {
      parentAbortHandler = () => controller.abort();
      options.signal.addEventListener("abort", parentAbortHandler);
      if (options.signal.aborted) {
        controller.abort();
      }
    }

    const timeoutId = setTimeout(() => {
      controller.abort(new Error("Timeout waiting for observation predicate."));
    }, timeoutMs);

    try {
      for await (const snapshot of this.watchAddress({
        ...options,
        signal: controller.signal
      })) {
        if (options.predicate(snapshot)) {
          clearTimeout(timeoutId);
          return snapshot;
        }
      }
    } catch (e: any) {
      clearTimeout(timeoutId);
      if (e.name === "AbortError" || e.message?.includes("Timeout") || e.message?.includes("aborted") || e.message?.includes("Aborted") || e.message?.includes("Operation")) {
        const error = new Error(e.message || "Timeout waiting for address state");
        (error as any).code = "OBSERVATION_TIMEOUT";
        throw error;
      }
      throw e;
    } finally {
      if (options.signal && parentAbortHandler) {
        options.signal.removeEventListener("abort", parentAbortHandler);
      }
    }

    throw new Error("Observation ended without meeting predicate");
  }

  private computeFingerprint(snapshot: AddressObservationSnapshot): string {
    // We exclude observedAt to only trigger on semantic state changes
    const { observedAt, ...rest } = snapshot;
    // Simple deterministic stringification
    return JSON.stringify(rest, (key, value) =>
      typeof value === 'bigint'
        ? value.toString()
        : value // return everything else unchanged
    );
  }

  private async persistArtifact(snapshot: AddressObservationSnapshot): Promise<void> {
    const artifactData = {
      schema: ARTIFACT_SCHEMAS.ADDRESS_OBSERVATION || "hardkas.observation.address.v1",
      type: "address_observation",
      execution: snapshot.execution,
      address: snapshot.address,
      mempool: snapshot.mempool,
      utxos: snapshot.utxos,
      totals: {
        mempoolIncomingSompi: snapshot.totals.mempoolIncomingSompi.toString(),
        acceptedUtxoSompi: snapshot.totals.acceptedUtxoSompi.toString()
      },
      virtual: {
        daaScore: snapshot.virtual.daaScore?.toString()
      },
      observedAt: snapshot.observedAt.toISOString(),
      networkId: snapshot.execution.network,
      mode: snapshot.execution.mode,
      hardkasVersion: HARDKAS_VERSION, // N8 / T-VER: the version module is the only source of the product version
      version: "1.0.0-alpha",
      hashVersion: CURRENT_HASH_VERSION,
      createdAt: new Date().toISOString()
    };

    // Cast it to any because the exact schema requires base fields
    const { ProjectArtifactStore } = await import("@hardkas/artifacts");
    
    // Hash it for lineage
    const contentHash = calculateContentHash(artifactData, CURRENT_HASH_VERSION);
    (artifactData as any).contentHash = contentHash;

    const store = new ProjectArtifactStore(this.sdk.workspace?.root || process.cwd());
    await store.writeArtifact(artifactData as any);
  }
}
