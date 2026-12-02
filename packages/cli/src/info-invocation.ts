/**
 * MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · an invocation that only prints help or the version, or that runs
 * `security audit`, never runs the project's `hardkas.config.*`: the config is code, and `hardkas --version` or
 * `hardkas tx sign --help` in a folder below a planted config ran it (it saw every environment variable). A security
 * audit inspects a workspace and must not execute it. One exception: help for `task`, which lists the tasks the config
 * declares, still loads it.
 *
 * The test is on the raw argv, before commander parses it (the config is loaded before the program exists): a help or
 * version flag anywhere before `--`, the `help` command, no arguments at all (commander prints the help), or the
 * `security audit` command. A real command misread as one of these only loses the config's task list and extension
 * switches for that run; every command that needs the config loads it itself.
 */
const HELP_OR_VERSION_FLAGS = new Set(["--help", "-h", "--version", "-V"]);
/** Global options that take a value (program.ts), so that value is not read as a command name. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set(["--workspace"]);

export function isInfoOnlyInvocation(argv: readonly string[]): boolean {
  const args: string[] = [];
  for (const arg of argv.slice(2)) {
    if (arg === "--") break;
    args.push(arg);
  }
  if (args.length === 0) return true;

  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith("-")) positionals.push(arg);
  }

  const command = positionals[0] === "help" ? positionals.slice(1) : positionals;
  if (command[0] === "task") return false;
  if (positionals[0] === "help") return true;
  if (args.some((a) => HELP_OR_VERSION_FLAGS.has(a))) return true;
  return positionals[0] === "security" && positionals[1] === "audit";
}
