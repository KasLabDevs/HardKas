---
title: Tests and debugging
description: Run a HardKAS project's vitest tests from the IDE, follow the run, read the results, and debug tests and SilverScript contracts with breakpoints and stepping.
---

# <img src="../../apps/docs/static/img/ide/icons/tests.png" alt="" width="28" height="28" /> Tests and debugging

The IDE runs the project's own **vitest** tests (HardKAS templates ship vitest; run `npm install` first). The **Tests** view is the flask icon in the top block of the rail, with Explorer and Scripts.

Tests and both debuggers run only in a folder you trust. In **Restricted mode**, click **Trust this folder** in the banner first.

<img src="../../apps/docs/static/img/ide/tests.png" alt="The Tests view after a run with one failure" width="352" />

## Running tests

**Run all** in the Tests view, **Run → Run all tests**, **Run → Run tests in this file**, or right-click a test file. The IDE runs `npx vitest run` in the Console and shows the results here. There is no shortcut for a run and no stop button.

While vitest runs, the view lists each test file as it finishes, with how many of its tests passed and the names of the ones that failed. The bar grows green and turns red at the first failure. When vitest ends, the full results replace the list.

## Reading the results

- Above the bar: runs, failures, skipped and the time the run ended. The bar is green, or red when something failed.
- Files expand into their tests; double-click one to open it at that line. Hover a file to run or debug only that file.
- Select a failing test for the message, **Debug this test** and **Fix with AI** (hands it to the [assistant's agent](./assistant.md)).

## Debugging tests

The test debugger stops on breakpoints in your own `.ts` files and lets you step, read variables and watch expressions. It runs vitest under the Node inspector.

1. Open a test file and click the gutter next to a line number, or press **F9** on the line. A red dot marks the breakpoint.
2. Press **F5**, or use **Run → Debug tests in this file**, right-click in the file → **Debug tests in this file**, the Explorer's **Debug As** menu, or the bug buttons in the Tests view. **Debug this test** runs only the selected test.
3. When a breakpoint is hit, the editor opens at that line and the **Tests** view shows the debugger.

| Keys | Action |
| --- | --- |
| F5 | Start (on a test file) / Continue |
| F10 | Step over |
| F11 | Step into |
| Shift+F11 | Step out |
| Shift+F5 | Stop |
| F9 | Toggle breakpoint on the cursor line |

While paused, the Tests view shows the controls (continue, step over, into and out, restart, stop), the call stack (click a frame to jump to it), the variables of the selected frame and your watch expressions, evaluated at every stop. It also lists the breakpoints, offers **Pause when an exception is thrown** (for your own code only) and shows the test output.

**Run → Debug all tests** debugs the whole suite; **Run → Remove all breakpoints** clears them.

### Good to know

- Breakpoints are kept per project and follow their lines while you edit. A breakpoint on a line with no code moves to the next line that has code; the Tests view shows where it really stops.
- Test timeouts are off while debugging, so a paused test does not fail with "Test timed out".
- Stepping skips library code (`node_modules` and Node internals).
- **Debug this test** selects by test title, so tests with the same title in other `describe` blocks run too.
- A debug run does not update the results tree. Its output is in the **Test output** section of the debugger.
- Watch expressions and the exception option are not kept after a reload.
- Debugger keys do nothing while a terminal has focus.
- Only one debug session runs at a time.

## Debugging SilverScript contracts

The **SilverScript compiler** view has a **SilverScript debugger**. It runs one entry of the open `.sil` contract on the Kaspa script engine, line by line, and shows the arguments, the locals and the script stack.

1. Click the gutter of the `.sil` file to set breakpoints (the same red dots as for tests).
2. In **SilverScript debugger**, pick the entry and fill its arguments. A `sig` argument is signed by the simnet dev account you choose.
3. Click the **Debug** button (it names the entry). It stops on the first line.
4. Use **Continue** (to the next breakpoint), **Over**, **Into**, **Out**, **Opcode** (one script opcode) and **Stop**. **Eval** evaluates an expression with the current values.

The run ends with "The entry ran to the end: every require passed", or with **Rejected at line N** on the `require` that failed (click it to go to that line).

The constructor arguments come from the view's **Constructor arguments (JSON array)** box. If it is empty and every constructor parameter is a `pubkey`, compiling the contract fills it with the dev accounts' public keys. Other parameter types need a value. **Show the dev accounts' public keys (for pubkey arguments)** lists keys you can paste.

The debugger needs `cli-debugger`, the runner from SilverScript v1.0.0, which upstream does not publish as a binary. Build it yourself (`cargo build --release -p cli-debugger`) and put it in `~/.hardkas/toolchains/cli-debugger/1.0.0/`, or point `HARDKAS_SILVER_RUNNER` at it. The IDE runs it only after you click **Approve this build** for that exact file; a changed file asks again.

**Watch out:**

- It runs the entry on a test transaction with one input of this contract. It shows whether your `require`s accept these arguments, not that a node would accept a real spend. For that, deploy and spend on the local node from [Deploy & Run](./deploy-and-run.md).
- Removing a breakpoint during a session takes effect only in the next session. Adding one works at once.
- The debugger keys (F5, F10, F11) drive the test debugger only. Use the buttons here.
