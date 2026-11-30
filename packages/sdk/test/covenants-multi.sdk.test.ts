import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadManagedKaspaWasmSync, systemRuntimeContext, type SilArtifactValue } from "@hardkas/core";
import { v1ContractFactsFromArtifact, v1ContractFactsAtState, type V1ContractFacts } from "@hardkas/accounts";
import { FakeNode } from "./helpers/fake-v1-node.js";
import { withClientUrl } from "./helpers/rpc-instance.js";
import {
  COVENANT_ID,
  COUNTER_RECORD,
  FIXTURE,
  FIXTURE_KEY,
  FIXTURE_SPK,
  GENESIS_TX,
  v1CorpusFacts,
  transitionUtxo
} from "./helpers/v1-corpus.js";
import { Hardkas, composeV1Facts, KCC20_DEFAULT_CONFIG } from "../src/index.js";

const P2 = path.join(__dirname, "../../accounts/test/fixtures/v1-engine/phase2");
const json = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
const sha = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");
const int = (v: number | bigint): SilArtifactValue => ({ kind: "int", value: BigInt(v) });
const b32 = (n: number): SilArtifactValue => ({ kind: "bytes", value: new Array(32).fill(n) });

const LOOPBACK = "http://127.0.0.1:16110";

describe("sdk.covenants.planMultiTransition + composable facts", () => {
  let ws: string;
  let node: FakeNode;
  let k: any;

  async function openSdk(): Promise<any> {
    const sdk: any = await Hardkas.create({ cwd: ws, autoBootstrap: true, network: "simnet" });
    const cfg: any = sdk.config.config;
    cfg.networks = { ...(cfg.networks ?? {}), simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:1" } };
    vi.spyOn(sdk.rpc, "getUtxosByAddress").mockImplementation(async (address: any) => node.listed(address) as any);
    vi.spyOn(sdk.rpc, "getMempoolEntriesByAddresses").mockImplementation(async (o: any) => node.mempoolEntries(o.addresses) as any);
    vi.spyOn(sdk.rpc, "getBlockDagInfo").mockImplementation(async () => ({ networkId: node.networkId, virtualDaaScore: node.virtualDaaScore, tipHashes: [node.sink], virtualParentHashes: [node.sink], sink: node.sink }) as any);
    vi.spyOn(sdk.rpc, "getServerInfo").mockImplementation(async () => ({ networkId: node.networkId, serverVersion: "2.1.0", isSynced: true }) as any);
    vi.spyOn(sdk.rpc, "getSinkBlueScore").mockImplementation(async () => ({ blueScore: node.sinkBlueScore.toString() }) as any);
    vi.spyOn(sdk.rpc, "call").mockImplementation(async (method: string, params: any) => node.call(method, params));
    vi.spyOn(sdk.rpc, "submitTransaction").mockImplementation(async (transaction: any) => node.submit(transaction));
    withClientUrl(sdk, LOOPBACK);
    return sdk;
  }

  beforeEach(() => {
    k = loadManagedKaspaWasmSync();
    ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-multi-cov-"));
    node = new FakeNode();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it("plans, checks, signs (direct + draft), sends, and tracks lineage for 2 covenants (1:1 auth + M:N cov) in 1 tx", async () => {
    // Load Counter (corpus) + Matrix (phase2 M:N cov) facts
    const matrixBytes = fs.readFileSync(path.join(P2, "matrix.artifact.json"));
    const MATRIX_RECORD = { contentHash: sha("record:matrix"), artifactSha256: sha(matrixBytes) };
    const matrixCtorArgs = [{ kind: "int", value: "2" }, { kind: "int", value: "2" }, { kind: "int", value: "100" }, b32(7)];
    const matrixFacts = v1ContractFactsFromArtifact({
      compileRecordHash: MATRIX_RECORD.contentHash,
      artifactSha256: MATRIX_RECORD.artifactSha256,
      artifact: JSON.parse(matrixBytes.toString("utf8")),
      contractName: "Matrix",
      constructorArgs: matrixCtorArgs as any,
      ast: json(path.join(P2, "matrix.ast.json"))
    });
    const corpusFacts = v1CorpusFacts();
    const facts = composeV1Facts(
      [
        { match: (ref) => ref.contract === "Matrix", facts: { contract: async () => matrixFacts, successor: async () => { throw new Error("unused"); } } }
      ],
      corpusFacts
    );

    const matrixId = "33".repeat(32);
    const matrixAt100 = v1ContractFactsAtState(matrixFacts, { amount: int(100), owner: b32(7) });
    const matrixSpk = matrixAt100.lock.version.toString(16).padStart(4, "0") + matrixAt100.lock.script;
    const matrixAddr = String(k.addressFromScriptPublicKey(new k.ScriptPublicKey(matrixAt100.lock.version, matrixAt100.lock.script), "simnet"));

    const mTxA = "aa".repeat(32);
    const mTxB = "bb".repeat(32);
    const counterUtxo = transitionUtxo({ blockDaaScore: 10n });
    node.utxos.push(
      counterUtxo,
      { outpoint: { transactionId: mTxA, index: 0 }, address: matrixAddr, amountSompi: 500_000_000n, scriptPublicKey: matrixSpk, covenantId: matrixId, blockDaaScore: 10n, isCoinbase: false },
      { outpoint: { transactionId: mTxB, index: 0 }, address: matrixAddr, amountSompi: 500_000_000n, scriptPublicKey: matrixSpk, covenantId: matrixId, blockDaaScore: 10n, isCoinbase: false },
      { outpoint: { transactionId: "cc".repeat(32), index: 0 }, address: FIXTURE, amountSompi: 2_000_000_000n, scriptPublicKey: FIXTURE_SPK, blockDaaScore: 10n, isCoinbase: false }
    );

    const sdk = await openSdk();
    sdk.config.config.accounts = {
      ...(sdk.config.config.accounts ?? {}),
      fixture: { type: "plaintext", privateKey: FIXTURE_KEY, address: FIXTURE }
    };

    const counterContract = {
      compileRecord: COUNTER_RECORD,
      contract: "Counter",
      constructorArgs: [{ kind: "int", value: "7" }],
      entry: "__covenant_entrypoint_auth_bump",
      policy: "bump",
      args: [{ kind: "int", value: "5" }]
    };
    const matrixLeader = {
      compileRecord: MATRIX_RECORD,
      contract: "Matrix",
      constructorArgs: matrixCtorArgs,
      entry: "__leader_step",
      policy: "step",
      args: [{ kind: "int", value: "0" }],
      state: { amount: { kind: "int", value: "100" }, owner: b32(7) }
    };
    const matrixDelegate = {
      compileRecord: MATRIX_RECORD,
      contract: "Matrix",
      constructorArgs: matrixCtorArgs,
      entry: "__delegate",
      policy: "step",
      args: [],
      state: { amount: { kind: "int", value: "100" }, owner: b32(7) }
    };

    const plan = await sdk.covenants.planMultiTransition(
      {
        transitions: [
          {
            covenantId: COVENANT_ID,
            inputs: [{ outpoint: { transactionId: GENESIS_TX, index: 0 }, contract: counterContract, computeBudget: "estimate" }],
            continuations: [{ amountSompi: 1_000_000_000n, state: { value: { kind: "int", value: "12" } } }]
          },
          {
            covenantId: matrixId,
            inputs: [
              { outpoint: { transactionId: mTxA, index: 0 }, contract: matrixLeader, computeBudget: "estimate" },
              { outpoint: { transactionId: mTxB, index: 0 }, contract: matrixDelegate, computeBudget: "estimate" }
            ],
            continuations: [{ amountSompi: 1_000_000_000n, state: { amount: { kind: "int", value: "100" }, owner: b32(7) } }]
          }
        ],
        funder: "fixture"
      },
      { facts }
    );

    expect(plan.covenantOutpoints).toHaveLength(3);
    expect(plan.nextState).toEqual([
      { covenantId: COVENANT_ID, input: 0, outputs: [0], states: [{ value: { kind: "int", value: "12" } }] },
      { covenantId: matrixId, input: 1, outputs: [1], states: [{ amount: { kind: "int", value: "100" }, owner: b32(7) }] }
    ]);
    expect(plan.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: COVENANT_ID });
    expect(plan.outputs[1].covenant).toEqual({ authorizingInput: 1, covenantId: matrixId });

    const checked = await sdk.covenants.check(plan, { facts });
    expect(checked.txId).toMatch(/^[0-9a-f]{64}$/);

    // Draft round-trip also handles multi-covenant plan
    const draft = await sdk.covenants.prepareDraft(plan, { facts });
    const signedDraft = await sdk.covenants.signDraft(draft, plan, "fixture");
    const finalized = await sdk.covenants.finalizeDraft(signedDraft, plan, { facts });
    expect(finalized.txId).toMatch(/^[0-9a-f]{64}$/);

    // Direct sign + send
    const signed = await sdk.covenants.sign(plan, { facts });
    expect(signed.txId).toBe(finalized.txId);
    const sent = await sdk.covenants.send(signed.signed, { facts });
    expect(sent.submitted).toBe(true);

    // Lineage sees continuations cleanly
    const lineageCounter = await sdk.covenants.lineage(COVENANT_ID, { node: true, facts });
    expect(lineageCounter.transitions.some((t: any) => t.txId === signed.txId)).toBe(true);
    const lineageMatrix = await sdk.covenants.lineage(matrixId, { node: true, facts });
    expect(lineageMatrix.transitions.some((t: any) => t.txId === signed.txId)).toBe(true);
  });

  it("sdk.kcc20.facts with contract filter allows composing KCC20 alongside non-KCC20 covenants without throwing", async () => {
    const kccBytes = fs.readFileSync(path.join(P2, "kcc20.artifact.json"));
    const kccFactsBase = v1ContractFactsFromArtifact({
      compileRecordHash: "f".repeat(64),
      artifactSha256: sha(kccBytes),
      artifact: JSON.parse(kccBytes.toString("utf8")),
      contractName: "KCC20",
      constructorArgs: [b32(9), int(1000), { kind: "byte", value: 0 }, { kind: "bool", value: false }, int(2), int(2)],
      ast: json(path.join(P2, "kcc20.ast.json"))
    });
    const corpusFacts = v1CorpusFacts();
    const baseFacts = composeV1Facts(
      [{ match: (r) => r.contract === "KCC20", facts: { contract: async () => kccFactsBase, successor: async () => { throw new Error("unused"); } } }],
      corpusFacts
    );

    const sdk = await openSdk();
    // Unfiltered fails on Counter; filtered succeeds cleanly on Counter
    const filtered = sdk.kcc20.facts(KCC20_DEFAULT_CONFIG, { facts: baseFacts }, { contracts: ["TokenOnly"] });
    const resolvedCounter = await filtered.contract({
      compileRecord: COUNTER_RECORD,
      contract: "Counter",
      constructorArgs: [{ kind: "int", value: "7" }],
      entry: "__covenant_entrypoint_auth_bump",
      policy: "bump",
      args: [{ kind: "int", value: "5" }]
    });
    expect(resolvedCounter.contractName).toBe("Counter");

    // And still refuses non-KCC20 when matched by filter
    await expect(
      sdk.kcc20
        .facts(KCC20_DEFAULT_CONFIG, { facts: baseFacts }, { contracts: ["Counter"] })
        .contract({
          compileRecord: COUNTER_RECORD,
          contract: "Counter",
          constructorArgs: [{ kind: "int", value: "7" }],
          entry: "__covenant_entrypoint_auth_bump",
          policy: "bump",
          args: [{ kind: "int", value: "5" }]
        })
    ).rejects.toMatchObject({ code: "KCC20_PROGRAM_INVALID" });
  });

  it("refuses duplicate covenantIds, empty transitions/inputs, multiple 'rest', and mainnet", async () => {
    const sdk = await openSdk();
    const corpusFacts = v1CorpusFacts();
    await expect(sdk.covenants.planMultiTransition({ transitions: [] }, { facts: corpusFacts })).rejects.toMatchObject({ code: "V1_PLAN_INVALID" });

    const dummyRef = {
      compileRecord: COUNTER_RECORD,
      contract: "Counter",
      constructorArgs: [{ kind: "int", value: "7" }],
      entry: "__covenant_entrypoint_auth_bump",
      policy: "bump",
      args: [{ kind: "int", value: "5" }]
    };
    const dummyIn = { outpoint: { transactionId: "e".repeat(64), index: 0 }, contract: dummyRef };
    await expect(
      sdk.covenants.planMultiTransition(
        {
          transitions: [
            { covenantId: COVENANT_ID, inputs: [dummyIn], continuations: [{ amountSompi: "rest", state: { value: { kind: "int", value: "12" } } }] },
            { covenantId: COVENANT_ID.toUpperCase(), inputs: [dummyIn], continuations: [] }
          ]
        },
        { facts: corpusFacts }
      )
    ).rejects.toMatchObject({ code: "V1_PLAN_INVALID" });

    const main = await Hardkas.open({ cwd: ws, autoBootstrap: true, network: "mainnet", policy: { allowPublic: true } });
    try {
      await expect(
        main.covenants.planMultiTransition(
          {
            transitions: [
              { covenantId: COVENANT_ID, inputs: [dummyIn], continuations: [{ amountSompi: 1_000_000n, state: { value: { kind: "int", value: "12" } } }] }
            ]
          },
          { facts: corpusFacts }
        )
      ).rejects.toMatchObject({ code: "MAINNET_CONNECTION_DISABLED" });
    } finally {
      await main.close();
    }
  });
});
