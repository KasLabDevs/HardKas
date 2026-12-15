import fs from "node:fs";
import readline from "node:readline";
import tty from "node:tty";

/*
 * MAINNET-ONE-DOOR-1 · decision 6: the question of a mainnet send is asked at this computer's console device itself,
 * never through the process's stdin, stdout or stderr, which a parent process (a pipe, a CI runner, an agent that runs
 * the command) reads and writes. Windows: `\\.\CONIN$` (read) and `\\.\CONOUT$` (write); elsewhere: `/dev/tty`, opened
 * once to read and once to write. Not exported from the package.
 *
 * What it does NOT prove (docs/concepts/security-model.md, "Mainnet send"):
 *  - that a person typed the code: anything that drives this console (a terminal automation tool, a remote desktop, a
 *    program with access to the console's input) can type it;
 *  - anything against code running in the same process: such code can open the device too, or replace this module;
 *  - a process with no console (a service, a detached child, a container without a TTY) cannot open it: the send is
 *    refused. A console nobody sees (a hidden window) can be opened: nobody answers and the question ends at its limit.
 */

export interface ConsoleDevice {
  /** The console's width in columns (80 when it does not say). */
  readonly columns: number;
  /** Writes text to the console device. Never throws (a console that went away is told nothing). */
  write(text: string): void;
  /** The next line typed at the console, without its line ending; rejects when `signal` aborts or the console closes. */
  readLine(signal: AbortSignal): Promise<string>;
  /** Releases the device. Idempotent; never throws. */
  close(): void;
}

/** The device paths read and written on this platform. */
export function consoleDevicePaths(platform: NodeJS.Platform = process.platform): { readonly read: string; readonly write: string } {
  return platform === "win32" ? { read: "\\\\.\\CONIN$", write: "\\\\.\\CONOUT$" } : { read: "/dev/tty", write: "/dev/tty" };
}

function closeFd(fd: number | undefined): void {
  if (fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    // already closed
  }
}

/**
 * Opens this computer's console device for one question. Throws (nothing asked) when there is no console device to
 * open, or what opens is not a terminal.
 */
export async function openConsoleDevice(): Promise<ConsoleDevice> {
  const paths = consoleDevicePaths();
  const win = process.platform === "win32";
  let inFd: number | undefined;
  let outFd: number | undefined;
  try {
    inFd = fs.openSync(paths.read, win ? "r+" : "r");
    outFd = fs.openSync(paths.write, win ? "r+" : "w");
  } catch (e) {
    closeFd(inFd);
    closeFd(outFd);
    const code = (e as { code?: unknown } | null)?.code;
    throw new Error(`this computer's console device (${paths.read}) could not be opened${typeof code === "string" ? ` (${code})` : ""}`);
  }
  if (!tty.isatty(inFd) || !tty.isatty(outFd)) {
    closeFd(inFd);
    closeFd(outFd);
    throw new Error(`what ${paths.read} opened is not a terminal`);
  }
  const input = new tty.ReadStream(inFd);
  const output = new tty.WriteStream(outFd);
  const rl = readline.createInterface({ input, terminal: false, crlfDelay: Infinity });
  let closed = false;
  const columns = typeof output.columns === "number" && output.columns >= 40 ? output.columns : 80;
  return {
    columns,
    write(text: string): void {
      if (closed) return;
      try {
        output.write(text);
      } catch {
        // the console went away: nothing to tell
      }
    },
    readLine(signal: AbortSignal): Promise<string> {
      return new Promise<string>((resolve, reject) => {
        if (closed) return reject(new Error("the console was closed before an answer"));
        const done = () => {
          rl.off("line", onLine);
          rl.off("close", onClose);
          signal.removeEventListener("abort", onAbort);
        };
        const onLine = (line: string) => {
          done();
          resolve(line);
        };
        const onClose = () => {
          done();
          reject(new Error("the console was closed before an answer"));
        };
        const onAbort = () => {
          done();
          reject(signal.reason instanceof Error ? signal.reason : new Error("the question was stopped"));
        };
        if (signal.aborted) return onAbort();
        rl.on("line", onLine);
        rl.once("close", onClose);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        rl.close();
      } catch {
        // nothing left
      }
      for (const stream of [input, output]) {
        try {
          stream.destroy();
        } catch {
          // nothing left
        }
      }
    }
  };
}
