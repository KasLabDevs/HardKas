/*
 * FINDINGS-CHECK 2026-12-02 · COV-AUTH-001 counts an authorization only where the spend fails without it. A signature
 * check (and OpCovInputCount, and a scriptPubKey read) counted wherever it appeared: unused, as an `if` condition, on one
 * side of an `||`. Each counter-example below can be spent by anyone and must get a HIGH finding; each control requires a
 * signature, or a co-spent covenant / fixed-script input (the KCC-20 owner modes), and must get none. Sources parsed by
 * the pinned silverc (--ast-only).
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { analyzeSilverScriptSecurity, parseSilverSourceAst } from "../src/index.js";

const SIL = `pragma silverscript ^0.1.0;

contract AuthShapes(pubkey owner, pubkey other, byte[32] ownerCov, byte[] payee, int amount) {
    function auth(sig s) : (bool) {
        return(checkSig(s, owner));
    }

    function mustSign(sig s) {
        require(checkSig(s, owner));
    }

    entry unusedSig(sig s) {
        bool ok = checkSig(s, owner);
        require(amount > 0);
    }

    entry ifSig(sig s) {
        if (checkSig(s, owner)) {
            require(amount > 0);
        }
    }

    entry orSig(sig s) {
        require(checkSig(s, owner) || amount > 0);
    }

    entry notSig(sig s) {
        require(!checkSig(s, owner));
    }

    entry reassigned(sig s) {
        bool ok = checkSig(s, owner);
        ok = true;
        require(ok);
    }

    entry covCountUnused() {
        int n = OpCovInputCount(ownerCov);
        require(amount > 0);
    }

    entry covCountChosen(byte[32] id) {
        require(OpCovInputCount(id) > 0);
    }

    entry ownInputScript() {
        require(tx.inputs[this.activeInputIndex].scriptPubKey == payee);
    }

    entry chosenInputScript(byte[] spk) {
        require(tx.inputs[1].scriptPubKey == spk);
    }

    entry required(sig s) {
        require(checkSig(s, owner));
    }

    entry bound(sig s) {
        bool ok = checkSig(s, owner);
        require(ok);
    }

    entry helperReturn(sig s) {
        require(auth(s));
    }

    entry helperBody(sig s) {
        mustSign(s);
    }

    entry bothBranches(sig s) {
        if (amount > 0) {
            require(checkSig(s, owner));
        } else {
            require(checkSig(s, owner));
        }
    }

    entry oneOfTwo(sig s, sig t) {
        require(checkSig(s, owner) || checkSig(t, other));
    }

    entry andSig(sig s) {
        require(amount > 0 && checkSig(s, owner));
    }

    entry looped(sig s) {
        for (i, 0, 2, 2) {
            require(checkSig(s, owner));
        }
    }

    entry coSpentCovenant() {
        require(OpCovInputCount(ownerCov) > 0);
    }

    entry coSpentInput(byte witness) {
        require(tx.inputs[unsigned(witness)].scriptPubKey == payee);
    }
}
`;

const SPENDABLE_BY_ANYONE = [
  "unusedSig",
  "ifSig",
  "orSig",
  "notSig",
  "reassigned",
  "covCountUnused",
  "covCountChosen",
  "ownInputScript",
  "chosenInputScript"
];
const AUTHORIZED = ["required", "bound", "helperReturn", "helperBody", "bothBranches", "oneOfTwo", "andSig", "looped", "coSpentCovenant", "coSpentInput"];

describe("FINDINGS-CHECK 2026-12-02 · COV-AUTH-001: a check authorizes only where the spend fails without it", () => {
  let report: Awaited<ReturnType<typeof analyzeSilverScriptSecurity>>;
  beforeAll(async () => {
    report = await analyzeSilverScriptSecurity({ source: SIL, ast: await parseSilverSourceAst(SIL) });
  }, 120_000);
  const auth = (fn: string) => report.findings.filter((f) => f.ruleId === "COV-AUTH-001" && f.functionName === fn);

  it("CA-1 counter-examples (a check unused, an if condition, one side of ||, negated, overwritten; a covenant count not required or chosen by the spender; the active input's own script; a script the spender chooses): HIGH", () => {
    for (const fn of SPENDABLE_BY_ANYONE) {
      expect(auth(fn).map((f) => [f.severity, f.confidence]), fn).toEqual([["HIGH", "HIGH"]]);
    }
    expect(auth("unusedSig")[0]!.description).toMatch(/does not authorize/);
  });

  it("CA-2 controls (required directly, through a variable, a helper's return or body, both branches, 1-of-2, a && side, a loop that runs; a co-spent covenant or fixed-script input): no finding", () => {
    for (const fn of AUTHORIZED) expect(auth(fn), fn).toEqual([]);
    expect(report.analyzedFunctions).toEqual(expect.arrayContaining([...SPENDABLE_BY_ANYONE, ...AUTHORIZED]));
  });

  it("CA-3 the KCC-20 reference token (owner by key, by script hash, by covenant id, else require(false)): its transfer and delegate entries stay unflagged", async () => {
    const file = path.resolve(__dirname, "../../accounts/test/fixtures/v1-engine/phase2/kcc20.sil");
    const source = fs.readFileSync(file, "utf8");
    const kcc = await analyzeSilverScriptSecurity({ source, ast: await parseSilverSourceAst(source) });
    expect(kcc.analyzedFunctions).toEqual(expect.arrayContaining(["transfer", "authorizeDelegate"]));
    expect(kcc.findings.filter((f) => f.ruleId === "COV-AUTH-001")).toEqual([]);
  }, 120_000);
});
