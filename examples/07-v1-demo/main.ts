import { Hardkas } from "@hardkas/sdk";
import path from "node:path";
import process from "node:process";

// A payment on the local simnet node: plan, sign, send. It also checks that the Kaspa runtime can sign version-1
// transactions. The payment itself is a version-0 transaction: HardKAS keeps payments on v0, and `sdk.tx.plan` has no
// version option (it used to be called here with `version: 1`, which was ignored, and the demo announced a v1
// transaction it never made). Version-1 transactions come from the covenant flows: examples/09-silver-reference
// (`--tx-version 1`), examples/10-covenant-dev-framework and examples/11-kcc20-token.
async function main() {
  console.log("Starting HardKAS payment demo (simnet)...");

  // Use local provider which points to vendor/kaspa-wasm
  const wasmPath = path.join(process.cwd(), "vendor", "kaspa-wasm");
  console.log(`Using WASM path: ${wasmPath}`);

  const sdk = await Hardkas.open({
    cwd: process.cwd(),
    network: "simnet",
    autoBootstrap: true,
    wasm: {
      provider: "local",
      path: wasmPath
    }
  });

  try {
    // 1. The runtime's capabilities, v1 signing among them
    const capabilities = await sdk.capabilities.probeEnvironment();
    console.log("Capabilities:", JSON.stringify(capabilities.kaspa, null, 2));
    if (!capabilities.kaspa.signingV1) {
      throw new Error("WASM environment does not support V1 signing");
    }

    // 2. Resolve accounts from the bootstrap (alice / bob)
    const fromAccount = await sdk.accounts.resolve("alice");
    const toAccount = await sdk.accounts.resolve("bob");
    console.log(`From: ${fromAccount.name} → ${fromAccount.address}`);
    console.log(`To:   ${toAccount.name} → ${toAccount.address}`);

    // 3. Start node with miner targeting the from account
    console.log("Resetting and starting node with miner...");
    await sdk.node.reset();
    await sdk.node.start({ mineTo: fromAccount.address });

    // 4. Wait for coinbase maturity
    console.log("Waiting for coinbase maturity (100 DAA blocks)...");
    await sdk.node.fundDevWallets([fromAccount.address!], { timeoutMs: 300_000 });
    const balance = await sdk.rpc.getBalanceByAddress(fromAccount.address!);
    console.log(`Balance: ${balance.balanceSompi} sompi`);

    // 5. Plan the payment
    console.log("Building the transaction plan...");
    const planArtifact = await sdk.tx.plan({
      from: "alice",
      to: "bob",
      amount: 100_000_000n // 1 KAS
    });
    const txVersion = planArtifact.txVersion ?? 0;

    console.log(`Plan created successfully (transaction version ${txVersion})`);
    console.log("Estimated Fee:", planArtifact.estimatedFeeSompi);

    // 6. Sign
    console.log("Signing the transaction...");
    const signedTx = await sdk.tx.sign(planArtifact, "alice");
    console.log("Signed successfully!");

    // 7. Submit
    console.log("Submitting the transaction...");
    const submitResult = await sdk.tx.send(signedTx);
    console.log("==========================================");
    console.log(`✅ Transaction (version ${txVersion}) submitted to the node`);
    console.log(`TXID: ${submitResult.txId}`);
    console.log("==========================================");

  } catch (error) {
    console.error("Error during the payment demo:");
    console.error(error);
  } finally {
    console.log("Stopping node...");
    await sdk.node.stop();
  }
}

main().catch(console.error);
