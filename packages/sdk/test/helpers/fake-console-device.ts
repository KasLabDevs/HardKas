import type { ConsoleDevice } from "../../src/mainnet-door/console-device.js";

/*
 * MAINNET-ONE-DOOR-1 · a stand-in for this computer's console device (src/mainnet-door/console-device.ts), for test
 * files that replace that module:
 *
 *   vi.mock("../src/mainnet-door/console-device.js", async (importOriginal) => {
 *     const { fakeConsoleDeviceModule } = await import("./helpers/fake-console-device.js");
 *     return fakeConsoleDeviceModule(await importOriginal());
 *   });
 *
 * The stand-in plays the person at the console; nothing in HardKAS answers the question. The real module opens
 * `\\.\CONIN$` / `\\.\CONOUT$` (Windows) or `/dev/tty`, which a test runner does not have.
 */

/** What the person at the console does when asked. */
export type ConsoleAnswer =
  /** types the code the question shows */
  | "code"
  /** answers nothing (the question ends at its time limit) */
  | "silence"
  /** the console goes away before an answer */
  | "close"
  /** types this text */
  | { readonly type: string }
  /** types what this returns, computed from the code shown (it may wait, and change things meanwhile) */
  | ((shownCode: string) => string | Promise<string>);

interface FakeState {
  answers: ConsoleAnswer[];
  failOpen: Error | undefined;
  opened: number;
  closed: number;
  written: string;
  shownCodes: string[];
}

const state: FakeState = { answers: [], failOpen: undefined, opened: 0, closed: 0, written: "", shownCodes: [] };

export const consoleFake = {
  /** The answers, one per question, in order; with none left the person says nothing. */
  get answers(): ConsoleAnswer[] {
    return state.answers;
  },
  set answers(value: ConsoleAnswer[]) {
    state.answers = [...value];
  },
  /** Opening the device throws this (no console). */
  get failOpen(): Error | undefined {
    return state.failOpen;
  },
  set failOpen(value: Error | undefined) {
    state.failOpen = value;
  },
  /** How many times the device was opened (one question each). */
  get opened(): number {
    return state.opened;
  },
  get closed(): number {
    return state.closed;
  },
  /** Everything written to the console. */
  text(): string {
    return state.written;
  },
  /** The codes the questions showed, in order. */
  codes(): string[] {
    return [...state.shownCodes];
  },
  reset(): void {
    state.answers = [];
    state.failOpen = undefined;
    state.opened = 0;
    state.closed = 0;
    state.written = "";
    state.shownCodes = [];
  },
  async open(): Promise<ConsoleDevice> {
    state.opened++;
    if (state.failOpen) throw state.failOpen;
    let lastCode = "";
    let closed = false;
    return {
      columns: 200,
      write(text: string): void {
        if (closed) return;
        state.written += text;
        const shown = /Type (\d{6}) to send/.exec(text);
        if (shown) {
          lastCode = shown[1]!;
          state.shownCodes.push(lastCode);
        }
      },
      readLine(signal: AbortSignal): Promise<string> {
        const answer: ConsoleAnswer = state.answers.length > 0 ? state.answers.shift()! : "silence";
        return new Promise<string>((resolve, reject) => {
          const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("the question was stopped"));
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
          const settle = (line: string) => {
            signal.removeEventListener("abort", onAbort);
            resolve(line);
          };
          if (answer === "silence") return;
          if (answer === "close") {
            signal.removeEventListener("abort", onAbort);
            reject(new Error("the console was closed before an answer"));
            return;
          }
          if (answer === "code") {
            setImmediate(() => settle(lastCode));
            return;
          }
          if (typeof answer === "function") {
            Promise.resolve()
              .then(() => answer(lastCode))
              .then(settle, (e) => {
                signal.removeEventListener("abort", onAbort);
                reject(e);
              });
            return;
          }
          setImmediate(() => settle(answer.type));
        });
      },
      close(): void {
        if (closed) return;
        closed = true;
        state.closed++;
      }
    };
  }
};

/** A wrong answer of the right shape: a six-digit code that is not the one shown. */
export const anotherCode = (shown: string): string => String((Number(shown) + 1) % 1_000_000).padStart(6, "0");

/** The module put in place of src/mainnet-door/console-device.js: the real device paths, the stand-in device. */
export function fakeConsoleDeviceModule(actual: Record<string, unknown>): Record<string, unknown> {
  return { ...actual, openConsoleDevice: () => consoleFake.open() };
}

/**
 * The process's stdin reads as a terminal (a mainnet send refuses at once when it does not: a pipe, a CI job). Returns
 * the function that puts it back.
 */
export function stdinIsTerminal(): () => void {
  const previous = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true });
  return () => {
    if (previous) Object.defineProperty(process.stdin, "isTTY", previous);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  };
}
