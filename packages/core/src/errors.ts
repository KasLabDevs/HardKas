export class HardkasError extends Error {
  readonly code: string;
  readonly cause?: unknown;
  readonly metadata?: Record<string, any> | undefined;

  constructor(code: string, message: string, options?: { cause?: unknown; metadata?: Record<string, any> | undefined }) {
    super(message);
    this.name = "HardkasError";
    this.code = code;
    this.cause = options?.cause;
    this.metadata = options?.metadata;
  }
}

export type InvariantDomain =
  | "semantic"
  | "replay"
  | "provenance"
  | "structural"
  | "operational";

export type InvariantSeverity = "warning" | "error" | "fatal";

export class InvariantViolationError extends HardkasError {
  readonly domain: InvariantDomain;
  readonly severity: InvariantSeverity;

  constructor(
    domain: InvariantDomain,
    message: string,
    options?: { severity?: InvariantSeverity; cause?: unknown }
  ) {
    super(`INVARIANT_VIOLATION_${domain.toUpperCase()}`, message, {
      cause: options?.cause
    });
    this.name = "InvariantViolationError";
    this.domain = domain;
    this.severity = options?.severity || "fatal";
  }
}

const PRUNED_CURSOR_TEXT = /prun|not in (?:the )?selected|unknown block|not found|cannot find|data is missing|retention root|source on its chain/i;

/**
 * MB-07 · shared classifier for kaspad v2.1.0 pruned/missing chain-cursor errors across observers and address history
 * ("cannot find header …", "… does not have retention root on its chain", "some data is missing …",
 * "… does not have source on its chain", "not found", "unknown block").
 */
export function isPrunedCursorError(error: unknown): boolean {
  const code = String((error as any)?.code ?? "").toUpperCase();
  if (code.includes("NOT_FOUND")) return true;
  const msg = String((error instanceof Error ? error.message : (error as any)?.message) ?? error ?? "");
  return PRUNED_CURSOR_TEXT.test(msg);
}
