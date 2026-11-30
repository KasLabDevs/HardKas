import { describe, it, expect } from "vitest";
import type { SilArtifactValue } from "@hardkas/core";
import { silverSignatureSlotKeys } from "../src/index.js";

const bytes32 = (hexByte: number): SilArtifactValue => ({
  kind: "bytes",
  value: new Uint8Array(32).fill(hexByte)
});

const fieldAccess = (source: string, field: string) => ({
  kind: "field_access",
  data: { source: { kind: "identifier", data: source }, field }
});

describe("silverSignatureSlotKeys dotted state fields", () => {
  const initHex = "11".repeat(32);
  const rotatedHex = "22".repeat(32);
  const baseAst: Record<string, unknown> = {
    params: [{ name: "initOwner", type_ref: { base: "pubkey" } }],
    fields: [{ name: "ownerPk", type_ref: { base: "pubkey" }, expr: { kind: "identifier", data: "initOwner" } }],
    functions: [
      {
        name: "checkOwn",
        entrypoint: false,
        params: [
          { name: "s", type_ref: { base: "sig" } },
          { name: "k", type_ref: { base: "pubkey" } }
        ],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [
                    { kind: "identifier", data: "s" },
                    { kind: "call", data: { name: "pubkey", args: [{ kind: "identifier", data: "k" }] } }
                  ]
                }
              }
            }
          }
        ]
      },
      {
        name: "checkOwnState",
        entrypoint: false,
        params: [
          { name: "st", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [{ kind: "identifier", data: "s" }, fieldAccess("st", "ownerPk")]
                }
              }
            }
          }
        ]
      },
      {
        name: "spendDirect",
        entrypoint: false,
        params: [
          { name: "prev", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [{ kind: "identifier", data: "s" }, fieldAccess("prev", "ownerPk")]
                }
              }
            }
          }
        ]
      },
      {
        name: "spendPubkeyCast",
        entrypoint: false,
        params: [
          { name: "prev_state", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [
                    { kind: "identifier", data: "s" },
                    { kind: "call", data: { name: "pubkey", args: [fieldAccess("prev_state", "ownerPk")] } }
                  ]
                }
              }
            }
          }
        ]
      },
      {
        name: "spendViaThis",
        entrypoint: false,
        params: [{ name: "s", type_ref: { base: "sig" } }],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [{ kind: "identifier", data: "s" }, fieldAccess("this", "ownerPk")]
                }
              }
            }
          }
        ]
      },
      {
        name: "spendViaHelperKey",
        entrypoint: false,
        params: [
          { name: "prev", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "function_call",
            data: {
              name: "checkOwn",
              args: [{ kind: "identifier", data: "s" }, fieldAccess("prev", "ownerPk")]
            }
          }
        ]
      },
      {
        name: "spendViaHelperState",
        entrypoint: false,
        params: [
          { name: "prev", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "function_call",
            data: {
              name: "checkOwnState",
              args: [{ kind: "identifier", data: "prev" }, { kind: "identifier", data: "s" }]
            }
          }
        ]
      },
      {
        name: "spendUnknownDotted",
        entrypoint: false,
        params: [
          { name: "prev", type_ref: { base: "State" } },
          { name: "s", type_ref: { base: "sig" } }
        ],
        body: [
          {
            kind: "require",
            data: {
              expr: {
                kind: "call",
                data: {
                  name: "checkSig",
                  args: [{ kind: "identifier", data: "s" }, fieldAccess("unknownVar", "ownerPk")]
                }
              }
            }
          }
        ]
      }
    ]
  };

  it("resolves prev.ownerPk, pubkey(prev_state.ownerPk), this.ownerPk, and helper calls from state or ctor", () => {
    const ctor = [bytes32(0x11)];
    const rotatedState = { ownerPk: bytes32(0x22) };

    expect(silverSignatureSlotKeys(baseAst, "spendDirect", ctor, {}, rotatedState)).toEqual({ s: [rotatedHex] });
    expect(silverSignatureSlotKeys(baseAst, "spendDirect", ctor, {})).toEqual({ s: [initHex] });
    expect(silverSignatureSlotKeys(baseAst, "spendPubkeyCast", ctor, {}, rotatedState)).toEqual({ s: [rotatedHex] });
    expect(silverSignatureSlotKeys(baseAst, "spendViaThis", ctor, {}, rotatedState)).toEqual({ s: [rotatedHex] });
    expect(silverSignatureSlotKeys(baseAst, "spendViaHelperKey", ctor, {}, rotatedState)).toEqual({ s: [rotatedHex] });
    expect(silverSignatureSlotKeys(baseAst, "spendViaHelperState", ctor, {}, rotatedState)).toEqual({ s: [rotatedHex] });
  });

  it("remains fail-closed (null) when dotted source is not a State param or this", () => {
    const ctor = [bytes32(0x11)];
    expect(silverSignatureSlotKeys(baseAst, "spendUnknownDotted", ctor, {}, { ownerPk: bytes32(0x22) })).toEqual({ s: null });
  });
});
