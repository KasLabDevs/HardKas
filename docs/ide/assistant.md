---
title: Assistant
description: The HardKAS IDE assistant runs the open-source OpenCode agent on free models, off until you turn it on. Ask and Agent, conversations, permissions and API keys.
---

# <img src="../../apps/docs/static/img/ide/icons/assistant.png" alt="" width="28" height="28" /> Assistant

The **Assistant** panel answers questions about Kaspa, SilverScript and your project (**Ask**), and can work on the project for you (**Agent**): edit files, compile, run tests and run HardKAS commands, with your approval (see [what asks and what does not](#what-asks-and-what-does-not)).

Open it with the Assistant button at the bottom of the rail, **View → Assistant** or **Help → Ask the Assistant**. It is docked on the right. Buttons at the top of the panel open it as a wide editor tab, or in a separate window that **Dock back** returns to the IDE.

## OpenCode, the default

By default the IDE runs **OpenCode**, an open-source coding agent (MIT license) that ships inside the app. OpenCode uses free models hosted by OpenCode, so you need no account and no API key. The default model is `opencode/deepseek-v4.1-flash-free`.

You can use another provider instead: your ChatGPT account (sign in, no API key), Anthropic (Claude) with your API key, or any OpenAI-compatible endpoint, such as a local Ollama. See [Settings](#settings) below.

## Off until you turn it on

<img src="../../apps/docs/static/img/ide/assistant-consent.png" alt="The assistant panel before it is turned on" width="282" />

On a fresh install nothing you type or open is sent. Until you agree, the panel shows "The assistant is off until you turn it on" with what will be sent, and two buttons:

- **Turn on OpenCode** turns it on.
- **Use my own provider** opens the settings, where you pick **ChatGPT / OpenAI** or **Claude (Anthropic)** and save.

To turn it off again, open the settings and click **Disable OpenCode**.

### What is sent

With OpenCode, these go to the model in use on OpenCode's servers:

- what you type, and the recent messages of the conversation;
- the open file, when you share it (the paperclip chip, below);
- the workspace files the agent reads while it works.

Each free model has its own data terms, listed on [opencode.ai/docs/zen](https://opencode.ai/docs/zen). OpenCode lists the default model as zero-retention and not used for training; some other free models keep data or use it to improve the model (`big-pickle`, for example). Check that page before you pick a model.

**Watch out:** the model in use is not always the one you picked. **auto** takes the strongest free model that is not rate-limited, and **Auto-switch to best available free model on rate limit & restore on reset** (on by default) moves to another free model when yours is rate-limited or unavailable. If a model's data terms matter to you, pick it yourself and turn that option off.

With a ChatGPT sign-in, the same things go to OpenAI, under your ChatGPT account. With Claude or an OpenAI-compatible endpoint, they go to that API, under its terms.

The agent never gets account keys, keystores or `.env` files: see [Files the agent cannot read](#files-the-agent-cannot-read).

## The panel

At the top:

- **New** starts a new conversation. The speech-bubble menu next to it lists this project's conversations: click one to reopen it, or delete it. On an empty panel, **Recent in this project** shows the latest ones.
- The book button (**Ask Kaspa Research GPT**) copies your question, the environment and the open file you share to the clipboard and opens the Kaspa Research GPT in ChatGPT, in your browser. The IDE sends nothing itself: you paste it there.
- The sliders button opens the [settings](#settings).

Below is the message box:

- **Ask** / **Agent** switches the mode of your next message. Both kinds of turns share one conversation. The IDE remembers your choice; a fresh install starts in **Agent**.
- The model name shows the model in use and opens the settings.
- The **paperclip chip** shows the open file: it is shared by default; click it to stop sharing (the name is struck through).
- Enter sends, Shift+Enter starts a new line, and the square button stops an answer or a run.

Each project keeps its own conversations on this machine: up to 30, each with its last 40 messages. A conversation is saved when an answer or a run ends. With no project open, nothing is saved.

## Ask

Ask only answers: nothing runs. With OpenCode or a ChatGPT sign-in, the agent works read-only and turns down any action the model asks for.

- The open file you share is sent up to its first 24,000 characters, in Ask and in Agent. Key files are never sent.
- Code blocks in answers have **Copy**, **Insert at the cursor in the editor** and **Save as a new file** (it asks for a path inside the project).

## Agent

Give the agent a goal, or pick one of the suggested goals. It sees the recent messages of the conversation, so you can follow up on what it did. While it works, the panel shows:

- its reasoning, under **Thought process** (click to open it);
- each action as a row: click it for its real output (failed ones open by themselves); the file name on a row, or **Open** in its details, opens that file;
- at the end, **Done** or **Stopped before completing**, with the number of tools it used and the time it took.

When the run ends, open files that you have not edited reload, and the file tree refreshes. Files with unsaved edits are never overwritten.

The agent needs an open project in a folder you trust (**Trust this folder** in the Restricted mode banner). With OpenCode or a ChatGPT sign-in, Ask also needs that trust while a project is open.

**"Done" is the model's own claim.** The IDE shows what it did; it does not check that the goal was reached. Read the steps, run the tests and look at the changes before you trust it.

### Fix with AI

A **Fix with AI** button appears on error lines in the [Console](./console-and-terminal.md) and on failing tests in the [Tests view](./tests-and-debugging.md). It switches to Agent mode and starts a run with that error or failure as the goal.

## Permission prompts

When the agent wants to do something that needs your OK, the run pauses and the panel asks "Allow this action in the workspace?". It shows the command, the file change or the HardKAS tool call, and reminds you that the action may come from a file or a page the agent read, and runs with your user in the project folder.

| Button | What happens |
| --- | --- |
| **Allow once** | Allows this one action. |
| **Allow all in turn** | Allows this and every later action of this run without asking again. |
| **Skip** | Declines it. With OpenCode or a ChatGPT sign-in the run stops ("Stopped: you declined …"). With Claude or an OpenAI-compatible endpoint the model is told and goes on without it. |

A question left unanswered for ten minutes counts as declined, and so does stopping the run.

### What asks and what does not

**With OpenCode or a ChatGPT sign-in** (both run the hosted OpenCode agent):

- **Runs without asking:** reading files, and HardKAS' read-only tools: workspace and environment status, listing and reading files, listing artifacts, querying the index, accounts and balances, transaction status, CLI help and the Kaspa docs.
- **Asks first:** every file edit, every shell command, and every other HardKAS tool: payments, deploys, contract spends, funding, node control, compiling and running tests.

**With Claude or an OpenAI-compatible endpoint**, the IDE runs its own agent. Only shell commands ask. Writing files, compiling, running tests and funding an account on the local node run without asking. A run stops after 16 model rounds.

**Watch out:** **Allow all in turn** really means all. With OpenCode it also approves payments and deploys later in the run, without showing them first. Use it only when you have seen what the run is doing.

### Files the agent cannot read

The agent is refused these files: `.hardkas/accounts.real.json`, `.hardkas/dev-accounts/`, `.hardkas/backups/`, the dev-server token, keystores, `.env` files (`.env`, `.env.local` …), SSH keys (`id_rsa`, `id_ed25519` …) and `.pem` files. OpenCode cannot reach files outside the project either.

A shell command you approve runs as you, with your rights: it can read anything you can. Read the command before you click **Allow once**.

## Settings

Click the sliders button at the top of the panel, or the model name under the message box. Pick a provider first:

| Provider | How it connects |
| --- | --- |
| **OpenCode** | Free hosted models, no key. **Sign in** is optional: it connects your OpenCode account. |
| **ChatGPT / OpenAI** | **ChatGPT Login (no API key)**: **Sign in** with your ChatGPT Plus or Pro subscription, in your browser. **API Key / Local (Ollama)**: any OpenAI-compatible endpoint, with your API key when it needs one. |
| **Claude (Anthropic)** | Your API key, in the `ANTHROPIC_API_KEY` environment variable (see [API keys](#api-keys-for-claude-and-openai)). |

Picking a provider resets Base URL and Model to its defaults. Then:

| Setting | What it does |
| --- | --- |
| Model | For OpenCode, its free models, strongest first, plus **auto** (the strongest one that is not rate-limited); **Refresh models** reloads the list. With ChatGPT, the model must be an `openai/…` id. Claude defaults to `claude-sonnet-5-5`. For an OpenAI-compatible endpoint, type the model it serves. |
| **Auto-switch to best available free model on rate limit & restore on reset** | OpenCode only, on by default (see [What is sent](#what-is-sent)). A rate-limited model shows when it resets; **Reset timers** clears those timers. |
| Base URL | For an OpenAI-compatible endpoint: `https://api.openai.com/v1` by default, or your own. For Claude, **Custom URL** shows it (`https://api.anthropic.com` by default). |
| API key | For an OpenAI-compatible endpoint: your key, kept in the system credential store. **Test** checks the connection. |
| Kaspa docs context | For Claude and an OpenAI-compatible endpoint: **Core pack: Agent Brief, SilverScript, getting started**, **Full docs corpus (larger context)** or **Off**. The settings show about how many tokens it adds per question. |

Buttons: **Save**, **Close**, **Remove key** (when a key is saved) and **Disable OpenCode**. The settings, without any key, are kept in `~/.hardkas-ide/assistant.json`. The Kaspa docs are fetched by the IDE and cached for a day in `~/.hardkas-ide/cache`.

**Sign in** starts a login in your browser (for OpenCode, with a code that the panel shows and copies for you). You can be signed in to one account at a time: sign out of OpenCode before you sign in with ChatGPT, and the other way round. Sign-ins are kept in `~/.hardkas-ide/opencode`, a folder the agent cannot read.

## API keys for Claude and OpenAI

OpenCode and a ChatGPT sign-in need no key.

**Claude (Anthropic)** takes its key from the `ANTHROPIC_API_KEY` environment variable; the settings have no field for it. They show the command to set it (`setx ANTHROPIC_API_KEY "sk-ant-..."` on Windows, `export ANTHROPIC_API_KEY="sk-ant-..."` on macOS and Linux) with **Copy command**, **Open Terminal**, **Refresh** and **Test**. On Windows the IDE sees a variable set with `setx` without a restart: click **Refresh**. On macOS and Linux, export it in your shell before you start the IDE. With a **Custom URL**, set `ANTHROPIC_BASE_URL` too: the command shown includes it. A key saved in the credential store by an earlier version still works until you click **Remove key**.

**OpenAI-compatible** (**API Key / Local (Ollama)**): type the key in **API key** and click **Save**, or set `OPENAI_API_KEY` before you start the IDE. A saved key goes to your system's credential store: **Windows Credential Manager**, the **macOS Keychain** or the **Secret Service** on Linux, under the name `hardkas-ide`. It is never written to a file, and the panel never gets it back: it shows only its last four characters ("saved …abcd"). A local server, such as Ollama at `http://localhost:11434/v1`, needs no key.

A variable wins over a saved key. The settings then say "from ANTHROPIC_API_KEY" (or `OPENAI_API_KEY`); remove the variable to manage the key in the IDE again. **Remove key** deletes the saved key.

A saved key is bound to the address it was saved for. If you change the Base URL, the IDE stops sending the key and the settings show the address it belongs to; save the key again for the new address.

**No credential store.** If the system has none (some Linux setups have no Secret Service running), saving fails with "Could not save the key in the system credential store". Use the environment variable instead.

**Keys from earlier versions.** Earlier versions saved the key in plain text in `~/.hardkas-ide/assistant.json`. The IDE moves such a key into the credential store and removes it from the file the next time it reads its settings. If it cannot (no credential store), the key stays in the file and the settings warn "still in a settings file: reset via command or set the variable". The IDE never writes a new key to that file.
