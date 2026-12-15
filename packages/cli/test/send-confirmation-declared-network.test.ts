import { describe, it, expect } from "vitest";
import { requireBroadcastConfirmation, sendConfirmationExempt, declaredNetworkName } from "../src/broadcast-confirmation.js";
import { namedNetworks, targetNetworkOf } from "../src/mainnet-guard.js";

// FINDINGS-CHECK 2026-12-02 · `tx send` decided its --yes exemption by the NAME it was given (`--network simnet`, or the
// signed artifact's networkId), while every other broadcasting command decides it by what the name DECLARES in the config
// (requireBroadcastConfirmation). A config entry called "simnet" that declares testnet-10 then skipped --yes on a public
// network, and the shortcut's mainnet checks looked at --network (else defaultNetwork) only, not at --target's network.
// sendConfirmationExempt is now `tx send`'s rule: every named network, as declared, must be the simulator or a simnet.

const aliasedSimnet = {
  defaultNetwork: "simnet",
  networks: {
    simnet: { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "ws://127.0.0.1:9" },
    mysim: { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:9" },
    prod: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: "ws://127.0.0.1:9" }
  },
  execution: {
    default: "local",
    targets: {
      local: { mode: "localnet", domain: "kaspa-l1", network: "simnet" },
      tn: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" },
      live: { mode: "rpc", domain: "kaspa-l1", network: "prod" }
    }
  }
};
const plain = { defaultNetwork: "simulated", networks: { simnet: { kind: "kaspa-node", network: "simnet" } } };

describe("FINDINGS-CHECK 2026-12-02 · tx send's --yes exemption follows what each network declares", () => {
  it("SC-1 a name that declares a public network is not exempt (it was, by its name); the plain simulator and simnet still are", () => {
    expect(sendConfirmationExempt(aliasedSimnet, ["simnet"]), "config 'simnet' declares testnet-10").toBe(false);
    expect(sendConfirmationExempt(plain, ["simnet"])).toBe(true);
    expect(sendConfirmationExempt(plain, ["simulated"])).toBe(true);
    expect(sendConfirmationExempt(undefined, ["simnet"])).toBe(true);
    // an alias that declares simnet is simnet (requireBroadcastConfirmation's rule)
    expect(sendConfirmationExempt(aliasedSimnet, ["mysim"])).toBe(true);
    expect(sendConfirmationExempt(aliasedSimnet, ["testnet-10"])).toBe(false);
  });

  it("SC-2 every network named must be exempt: --network simnet with --target on testnet-10 is not; nothing named is not", () => {
    expect(sendConfirmationExempt(plain, ["simnet", targetNetworkOf(aliasedSimnet, "tn")])).toBe(false);
    expect(sendConfirmationExempt(plain, ["simnet", undefined])).toBe(true);
    expect(sendConfirmationExempt(plain, [undefined, ""])).toBe(false);
  });

  it("SC-3 the same rule as the other broadcasting commands (requireBroadcastConfirmation) for one name", () => {
    for (const [config, name] of [[aliasedSimnet, "simnet"], [aliasedSimnet, "mysim"], [plain, "simnet"], [plain, "testnet-10"]] as const) {
      let refused = false;
      try {
        requireBroadcastConfirmation({ command: "x", network: name, yes: false, config: config as any });
      } catch {
        refused = true;
      }
      expect(sendConfirmationExempt(config as any, [name]), `${name}`).toBe(!refused);
    }
    expect(declaredNetworkName(aliasedSimnet, "simnet")).toBe("testnet-10");
    expect(declaredNetworkName(aliasedSimnet, "testnet-10")).toBe("testnet-10");
  });

  it("SC-4 the shortcut's mainnet identities include --target's network and every alias, as declared", () => {
    expect(namedNetworks(aliasedSimnet, [undefined, targetNetworkOf(aliasedSimnet, "live")], true)).toEqual(["prod", "mainnet"]);
    expect(namedNetworks(aliasedSimnet, ["prod", undefined], true)).toEqual(["prod", "mainnet"]);
    // nothing named: the workspace's own network (its execution default), as declared
    expect(namedNetworks(aliasedSimnet, [undefined, undefined], true)).toEqual(["simnet", "testnet-10"]);
  });
});
