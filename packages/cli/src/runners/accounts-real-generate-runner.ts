import {
  loadOrCreateRealAccountStore,
  loadRealAccountStoreSync,
  saveRealAccountStore,
  importRealDevAccount,
  KaspaSdkKeyGenerator,
  RealDevAccount,
  KeystoreManager
} from "@hardkas/accounts";
import type { NetworkId } from "@hardkas/core";
import path from "node:path";
import fs from "node:fs";
import { acquirePassword } from "./secrets.js";
import { UI } from "../ui.js";
import { withSdk } from "./with-sdk.js";
import { assertAccountName, assertAccountNamesFree, keystorePathIn } from "./keystore-names.js";

export interface AccountsRealGenerateOptions {
  name?: string;
  count?: number;
  networkId?: "simnet" | "testnet-10" | "mainnet";
  unsafePlaintext?: boolean;
  passwordStdin?: boolean;
  passwordEnv?: string;
  yes?: boolean;
  /** Machine-readable output: never prompts. */
  json?: boolean;
  workspaceRoot?: string;
  /** ECDSA spends · `--ecdsa`: the account's address is its key's ECDSA P2PK address (recorded as keyScheme "ecdsa"). */
  ecdsa?: boolean;
}

export async function runAccountsRealGenerate(
  options: AccountsRealGenerateOptions
): Promise<{
  accounts: RealDevAccount[];
  formatted: string;
}> {
  // ESCALÓN 4 · P36 · MAINNET TOTAL LOCKDOWN: no mainnet key is made while mainnet is locked down. Kaspa's sighash does
  // not commit to the network, so a mainnet key in the store could sign a manipulated plan. Refused with the signing code
  // first, before any name, password or SDK is touched: every spelling (`mainnet`, `mainnet-<n>`, `kaspa`,
  // `kaspa-mainnet`, any case) and every config entry that declares one (an alias such as `prod`).
  const { refuseMainnetSigning, workspaceConfigForGuard } = await import("../mainnet-guard.js");
  const guardConfig = await workspaceConfigForGuard(options.workspaceRoot);
  refuseMainnetSigning(guardConfig, [options.networkId], "accounts real generate: no mainnet key is made while mainnet is locked down");
  const generator = new KaspaSdkKeyGenerator(
    options.networkId ? { networkId: options.networkId } : {}
  );
  const count = options.count || 1;

  // AUD-20: a mainnet key is never written in plaintext; refused before anything is generated. A6 (audit 2026-11-13): every
  // mainnet spelling and every config alias that declares mainnet, not the literal "mainnet" only, so the refusal still
  // holds the day the signing lockdown above (which answers first today) is lifted.
  const { isMainnetNetworkId, declaredNetworkIdOf } = await import("@hardkas/core");
  const plaintextNetwork = options.networkId ?? "simnet";
  if (options.unsafePlaintext && (isMainnetNetworkId(plaintextNetwork) || isMainnetNetworkId(declaredNetworkIdOf(guardConfig, plaintextNetwork)))) {
    const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "PLAINTEXT_MAINNET_FORBIDDEN",
      "Plaintext storage is refused for mainnet keys. Nothing was generated; generate an encrypted account (--password-env <VAR> or --password-stdin).",
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }

  const cwd = options.workspaceRoot || process.cwd();
  const generatedAccounts: RealDevAccount[] = [];

  // Demo-ready · E20: one requested account gets exactly the requested name; several are numbered.
  const names = Array.from({ length: count }, (_, i) =>
    count === 1 && options.name ? options.name : options.name ? `${options.name}${i + 1}` : `account${i}`
  );
  // CONTAINMENT-2 (R1-I1): every name is decided before anything is prompted for, read or written: a valid account
  // name and, for an encrypted account, ONE plain keystore file of this workspace's keystore directory.
  names.forEach(assertAccountName);
  const keystoreTarget = options.unsafePlaintext
    ? undefined
    : await withSdk(options.workspaceRoot ? { cwd: options.workspaceRoot } : {}, (sdk) => ({
        dir: sdk.workspace.keystoreDir,
        root: sdk.workspace.root,
        paths: names.map((n) => keystorePathIn(sdk, n))
      }));
  // A taken name is refused before anything is prompted for or written: in encrypted mode
  // the keystore file used to be written first, overwriting the existing account's keystore,
  // and only then did the store refuse the duplicate name (the account kept pointing at a
  // keystore holding another key).
  const existing = loadRealAccountStoreSync({ cwd })?.accounts ?? [];
  assertAccountNamesFree(names, existing, keystoreTarget?.dir, "generated");

  // The password (or the plaintext confirmation) comes before anything is written: without one the
  // command fails here, with no store, keystore or account left behind.
  let password = "";
  if (!options.unsafePlaintext) {
    password = await acquirePassword({
      stdin: options.passwordStdin,
      env: options.passwordEnv,
      interactive: !options.json,
      message: `Enter password to encrypt ${count} new account(s):`
    });
    if (!password) throw new Error("Password is required for encrypted storage.");
  } else {
    UI.warning("LEGACY MODE: Generating accounts in plaintext is unsafe.");
    if (!options.yes) {
      const confirmed = await UI.confirm(
        "Are you sure you want to store these keys in plaintext?"
      );
      if (!confirmed) throw new Error("Generation cancelled.");
    }
  }

  // ACCOUNT-STORE-NETWORK-1: a store created here is labelled with the requested network, and every entry records the
  // network its key was made for (the store used to be "simnet" and entries carried none, whatever was asked)
  const network = (options.networkId || "simnet") as NetworkId;
  let store = await loadOrCreateRealAccountStore({ cwd, networkId: network });

  for (let i = 0; i < count; i++) {
    const name = names[i]!;

    // Attempt generation (ECDSA spends: --ecdsa gives the key's ECDSA P2PK address)
    const generated = await generator.generateAccount({
      ...(options.networkId ? { networkId: options.networkId } : {}),
      ...(options.ecdsa ? { keyScheme: "ecdsa" as const } : {})
    });

    let keystoreRef: string | undefined;

    if (!options.unsafePlaintext) {
      const keystore = await KeystoreManager.createEncryptedKeystore(
        {
          address: generated.address,
          privateKey: generated.privateKey!,
          network: options.networkId || "simnet",
          ...(generated.keyScheme === "ecdsa" ? { keyScheme: "ecdsa" as const } : {})
        },
        password,
        {
          label: name,
          network: options.networkId || "simnet"
        }
      );

      // the path decided (and contained) before anything was prompted for
      const filePath = keystoreTarget!.paths[i]!;
      if (!fs.existsSync(keystoreTarget!.dir)) fs.mkdirSync(keystoreTarget!.dir, { recursive: true });
      await KeystoreManager.saveEncryptedKeystore(filePath, keystore);
      keystoreRef = path.relative(keystoreTarget!.root, filePath).split(path.sep).join("/");
    }

    store = importRealDevAccount(store, {
      name,
      address: generated.address,
      network,
      ...(generated.publicKey ? { publicKey: generated.publicKey } : {}),
      ...(options.unsafePlaintext && generated.privateKey
        ? { privateKey: generated.privateKey }
        : {}),
      ...(keystoreRef ? { keystoreRef } : {}),
      ...(generated.keyScheme === "ecdsa" ? { keyScheme: "ecdsa" as const } : {})
    });

    generatedAccounts.push(store.accounts[store.accounts.length - 1]!);
  }

  // FINDINGS-CHECK 2026-12-02: saved where it was read (`cwd`, the invocation's workspace). It was saved under
  // process.cwd(): run from a subdirectory of the workspace, the new accounts went to a stray store there while the
  // workspace's store (and its keystore directory) never listed them.
  await saveRealAccountStore(store, { cwd });

  const lines = [
    `Generated ${count} real dev account(s)`,
    "",
    "WARNING: Development keys only. Do not use on mainnet.",
    ""
  ];

  generatedAccounts.forEach((a) => {
    lines.push(`Name:    ${a.name}`);
    lines.push(`Address: ${a.address}${a.keyScheme === "ecdsa" ? " (ECDSA)" : ""}`);
    lines.push(`Private: yes (masked)`);
    lines.push("");
  });

  return {
    accounts: generatedAccounts,
    formatted: lines.join("\n")
  };
}
