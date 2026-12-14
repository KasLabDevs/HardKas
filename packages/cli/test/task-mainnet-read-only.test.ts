import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { childEnv, cliDist, makeConsumerDir, removeConsumerDir, type ConsumerDir } from "./first-contact-helpers.js";

// P3b, confirmed by the owner on 2026-12-07: `hardkas task` runs code the user wrote, in this process, with an SDK
// instance, as `hardkas run` runs a script, so it reads mainnet only (decision 3). The command puts its process under the
// read-only rule before the task runs (@hardkas/core enterMainnetRunReadOnly), whatever network it runs on, and nothing
// puts it back: what the task leaves behind runs under it too. Until 2026-12-07 the command put the variable back once
// the task had returned, and this test showed a timer the task left running after that, outside the rule: its expectation
// is turned around. The other routes, nesting and scripts: task-mainnet-read-only-adversarial.test.ts. A rule of
// HardKAS's routes, not a sandbox: the task runs as the user.

const CONFIG = `import fs from "node:fs";
import { defineHardkasConfig } from "@hardkas/config";
import { task, isMainnetRunReadOnly } from "@hardkas/core";

const variable = () => process.env.HARDKAS_RUN_MAINNET_READ_ONLY ?? "<unset>";

export default defineHardkasConfig({
  tasks: {
    probe: task("probe", "reports the read-only rule while it runs and after").action(async () => {
      // a timer that runs once the task has returned, before the command ends
      setTimeout(() => fs.writeFileSync("after.txt", JSON.stringify({ variable: variable(), rule: isMainnetRunReadOnly() })), 0);
      return { during: variable(), rule: isMainnetRunReadOnly() };
    })
  }
});
`;

let consumer: ConsumerDir | undefined;
afterEach(() => {
  removeConsumerDir(consumer);
  consumer = undefined;
});

function runProbe(dir: string, preset: string | undefined) {
  const env = childEnv(preset === undefined ? {} : { HARDKAS_RUN_MAINNET_READ_ONLY: preset });
  if (preset === undefined) delete env.HARDKAS_RUN_MAINNET_READ_ONLY;
  const r = spawnSync(process.execPath, [cliDist, "task", "probe", "--json"], { cwd: dir, encoding: "utf8", env, timeout: 120_000 });
  return { status: r.status, stdout: r.stdout ?? "", out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

describe("P3b · `hardkas task` puts its process under the mainnet read-only rule before the task runs, and nothing puts it back", () => {
  for (const preset of [undefined, "keep-me"]) {
    it(`with HARDKAS_RUN_MAINNET_READ_ONLY ${preset === undefined ? "unset" : `= "${preset}"`} before: under the rule while the task runs, and still after it returned`, () => {
      consumer = makeConsumerDir("hk-task-ro-", ["config", "core", "sdk"]);
      fs.writeFileSync(path.join(consumer.dir, "hardkas.config.ts"), CONFIG);
      const r = runProbe(consumer.dir, preset);
      expect(r.status, r.out).toBe(0);
      const env = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
      expect(env).toMatchObject({ ok: true, command: "task", result: { task: "probe", output: { during: "1", rule: true } } });
      const after = path.join(consumer.dir, "after.txt");
      expect(fs.existsSync(after), "the task's timer did not run before the command ended").toBe(true);
      expect(JSON.parse(fs.readFileSync(after, "utf8"))).toEqual({ variable: "1", rule: true });
      // off mainnet, no notice: the rule only refuses what is for mainnet
      expect(r.out).not.toMatch(/hardkas task on [^:]+: read-only/);
    });
  }
});
