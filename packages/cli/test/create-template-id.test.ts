import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { registerCreateCommand } from "../src/commands/create.js";

// -----------------------------------------------------------------------------
// FINDINGS-CHECK 2026-12-02 · `hardkas create <template> <dest>` joined the template argument into the templates path
// unchecked: `create ../.. dest` copied any folder the user can read into dest (and --install ran npm install in that
// copy). A template id is now one plain name; anything else is TEMPLATE_ID_INVALID (exit 2) before anything is resolved,
// read or copied. Run in-process (the command's own action), destinations in throwaway temp directories.
// -----------------------------------------------------------------------------

const made: string[] = [];
const tmp = (label: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `hk-create-id-${label}-`));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function create(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerCreateCommand(program);
  await program.parseAsync(["create", ...args], { from: "user" });
}

describe("FINDINGS-CHECK 2026-12-02 · hardkas create takes a template id, never a path", () => {
  it("CT-1 a path, a parent reference, an absolute path or a name outside [a-z0-9-] is TEMPLATE_ID_INVALID (exit 2); nothing is created", async () => {
    const root = tmp("dest");
    const ids = ["..", "../..", "../../..", "..\\..", "payment-app/..", "payment-app/../..", "./payment-app", root, "C:\\Windows", "/etc", "Payment-App", "payment_app", ".hidden", "payment-app ", ""];
    for (const [i, id] of ids.entries()) {
      const dest = path.join(root, `d${i}`);
      await expect(create([id, dest]), JSON.stringify(id)).rejects.toMatchObject({ code: "TEMPLATE_ID_INVALID", exitCode: 2 });
      expect(fs.existsSync(dest), JSON.stringify(id)).toBe(false);
    }
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("CT-2 an unknown plain id is still TEMPLATE_NOT_FOUND; a shipped template still scaffolds", async () => {
    const root = tmp("ok");
    await expect(create(["no-such-template", path.join(root, "x")])).rejects.toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    const dest = path.join(root, "my-payments");
    await create(["payment-app", dest]);
    const pkg = JSON.parse(fs.readFileSync(path.join(dest, "package.json"), "utf8"));
    expect(pkg.name).toBe("my-payments");
  });
});
