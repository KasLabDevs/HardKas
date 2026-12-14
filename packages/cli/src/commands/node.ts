import { handleLockError } from "../ui.js";
import { Command } from "commander";
import { handleError, UI } from "../ui.js";
import { getOutput } from "../output.js";
import { runNodeStart } from "../runners/node-start-runner.js";
import { runNodeStatus } from "../runners/node-status-runner.js";
import { runNodeStop } from "../runners/node-stop-runner.js";
import { runNodeRestart } from "../runners/node-restart-runner.js";
import { runNodeReset } from "../runners/node-reset-runner.js";
import { runNodeLogs } from "../runners/node-logs-runner.js";
import { HardkasSchemas } from "@hardkas/artifacts";

// CLI-RUNTIME-CONTRACT-1: every node command says what Docker really did. A Docker that cannot be
// asked is the typed DOCKER_UNAVAILABLE from the runner (exit ≠ 0, one envelope in --json), never a
// "stopped" / "not found" that was not observed. With --json the result is one envelope on stdout.

export function registerNodeCommands(program: Command) {
  const nodeCmd = program
    .command("node", { hidden: true })
    .description("Legacy Docker node management (deprecated: prefer `hardkas localnet`)");

  nodeCmd
    .command("start")
    .description("Start local node (deprecated: use 'hardkas localnet start')")
    .option("--image <image>", "Docker image, pinned by digest: <repository>[:tag]@sha256:<64 hex> (default: the pinned rusty-kaspad); an image without a digest is refused (NODE_IMAGE_DIGEST_REQUIRED)")
    .option(
      "--allow-floating-image",
      "No effect: the image must be pinned by digest (@sha256:<64 hex>); a floating tag is never run",
      false
    )
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output results as JSON", false)
    .action(async (options) => {
      const { withLock } = await import("@hardkas/core");
      try {
        // ESCALÓN 4 · P39: the image is pinned by digest, decided before the lock or Docker is touched
        const { assertNodeStartImagePinned } = await import("../runners/node-start-runner.js");
        assertNodeStartImagePinned(options);
        await withLock(
          {
            rootDir: process.cwd(),
            name: "node",
            command: "hardkas node start",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            UI.info("Starting Kaspa node (Docker)...");
            const result = await runNodeStart(options);
            if (options.json) {
              getOutput().writeJson({ ok: true, command: "node start", mode: "cli", result: result.status });
            } else {
              console.log(result.formatted);
            }
          }
        );
      } catch (e) {
        handleLockError(e);
      }
    });

  nodeCmd
    .command("stop")
    .description("Stop local node (deprecated: use 'hardkas localnet stop')")
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output results as JSON", false)
    .action(async (options) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "node",
            command: "hardkas node stop",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            const result = await runNodeStop({});
            if (options.json) {
              getOutput().writeJson({ ok: true, command: "node stop", mode: "cli", result });
            } else if (result.stopped) {
              UI.success(`Node stopped (Container: ${result.containerName})`);
            } else {
              UI.info(`No node container '${result.containerName}' to stop (nothing was running).`);
            }
          }
        );
      } catch (e) {
        handleLockError(e);
      }
    });

  nodeCmd
    .command("restart")
    .description("Restart local node (deprecated: use 'hardkas localnet reset' or stop/start)")
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output results as JSON", false)
    .action(async (options) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "node",
            command: "hardkas node restart",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            const result = await runNodeRestart({});
            if (options.json) {
              getOutput().writeJson({ ok: true, command: "node restart", mode: "cli", result: result.status });
            } else {
              console.log(result.formatted);
            }
          }
        );
      } catch (e) {
        handleLockError(e);
      }
    });

  nodeCmd
    .command("reset")
    .description(`Stop node and remove all local chain data ${UI.maturity("preview")}`)
    .option("--start", "Restart the node after reset", false)
    .option("--yes", "Skip confirmation prompt", false)
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output results as JSON", false)
    .action(async (options) => {
      const { withLock } = await import("@hardkas/core");
      // AUD-24: the reset acts on the workspace whose hardkas.config.* it runs under (its `.hardkas/kaspad` and its
      // lock); with no workspace it fails, and never falls back to the current directory
      const { loadHardkasConfig } = await import("@hardkas/config");
      const workspace = await loadHardkasConfig();
      if (!workspace.path) {
        const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
        throw new HardkasCliError(
          "WORKSPACE_NOT_FOUND",
          `No HardKAS workspace (hardkas.config.*) at or above ${process.cwd()}; 'node reset' deletes a workspace's node data and runs only inside one. Nothing was reset.`,
          { exitCode: HardkasExitCode.USAGE_ERROR }
        );
      }
      const root = workspace.cwd;
      try {
        await withLock(
          {
            rootDir: root,
            name: "node",
            command: "hardkas node reset",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            // JSON-ENVELOPE-RESIDUAL-2: --json never opens an interactive prompt. Without explicit
            // consent this is a usage error with zero side effects; interactive cancel is unchanged.
            if (options.json && !options.yes) {
              const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
              throw new HardkasCliError(
                "INTERACTIVE_PROMPT_IN_JSON_MODE",
                "'node reset --json' cannot ask for confirmation. Pass --yes to confirm. Nothing was reset.",
                { exitCode: HardkasExitCode.USAGE_ERROR }
              );
            }
            if (!options.yes) {
              const confirmed = await UI.confirm(
                "This will delete all local chain data. Are you sure?"
              );
              if (!confirmed) {
                console.log("  Aborted.");
                return;
              }
            }

            const result = await runNodeReset({ removeData: true, cwd: root });
            let started = undefined;
            if (options.start) {
              UI.info("Starting node...");
              started = await runNodeStart({ cwd: root });
            }
            if (options.json) {
              getOutput().writeJson({
                ok: true,
                command: "node reset",
                mode: "cli",
                result: { ...result.status, ...(started ? { started: started.status } : {}) }
              });
            } else {
              UI.success(result.formatted);
              if (started) console.log(started.formatted);
            }
          }
        );
      } catch (e) {
        handleLockError(e);
      }
    });

  nodeCmd
    .command("status")
    .description("Check node status")
    .option("--json", "Return status in JSON format", false)
    .action(async (options) => {
      try {
        const result = await runNodeStatus({});
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                schema: HardkasSchemas.NodeStatusV1,
                docker: {
                  // The runner now fails with DOCKER_UNAVAILABLE when Docker cannot be asked, so a
                  // status that was produced did come from a reachable Docker.
                  available: true,
                  daemonReady: result.status.statusText !== "not-found"
                },
                container: {
                  exists: result.status.statusText !== "not-found",
                  running: result.status.running,
                  name: result.status.containerName,
                  image: result.status.image
                },
                rpc: {
                  url: result.status.rpcUrl,
                  ready: result.status.rpcReady,
                  lastError: result.status.lastError,
                  transports: result.status.transports
                },
                ports: [
                  {
                    protocol: "grpc",
                    host: "127.0.0.1",
                    port: result.status.ports.rpc,
                    ready: result.status.transports.grpc.ready
                  },
                  {
                    protocol: "borsh",
                    host: "127.0.0.1",
                    port: result.status.ports.borshRpc,
                    ready: result.status.transports.borsh.ready
                  },
                  {
                    protocol: "json",
                    host: "127.0.0.1",
                    port: result.status.ports.jsonRpc,
                    ready: result.status.transports.json.ready
                  }
                ],
                dataDir: result.status.dataDir
              },
              null,
              2
            )
          );
        } else {
          console.log(result.formatted);
        }
      } catch (e) {
        handleError(e);
      }
    });

  nodeCmd
    .command("logs")
    .description(`View node logs ${UI.maturity("preview")}`)
    .option("--tail <n>", "Number of lines to show", "100")
    .option("--follow", "No effect: the logs are printed once (the last --tail lines), never followed", false)
    .option("--json", "Output results as JSON", false)
    .action(async (options) => {
      try {
        const result = await runNodeLogs({
          tail: parseInt(options.tail, 10)
        });
        if (options.json) {
          // JSON-ENVELOPE-RESIDUAL-2: exactly one JSON document on stdout.
          const { getOutput } = await import("../output.js");
          getOutput().writeJson({ ok: true, logs: result ?? "" });
        } else if (result) {
          console.log(result);
        }
      } catch (e) {
        handleError(e);
      }
    });
}
