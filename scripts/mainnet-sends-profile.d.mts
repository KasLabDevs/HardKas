// Types of scripts/mainnet-sends-profile.mjs (read by vitest.mainnet-sends.config.ts and scripts/mainnet-sends.global-setup.ts).
export declare const SWITCH_SOURCES: ReadonlyArray<{ readonly file: string; readonly names: readonly string[] }>;
export declare const SWITCH_DISTS: ReadonlyArray<{ readonly dir: string; readonly names: readonly string[] }>;
export declare const GATE_PATTERN: RegExp;
export declare function sendsOnSource(code: string, relFile: string): string | undefined;
export declare function gatedTestFiles(root: string): string[];
export declare function distSwitchChunks(
  root: string
): Array<{ file: string; dir: string; text: string; defs: Record<string, string[]> }>;
export declare function distSwitchState(root: string): "off" | "on";
export declare function sendsOnChunk(text: string, names: readonly string[]): string;
