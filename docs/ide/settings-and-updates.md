---
title: Settings and updates
description: The HardKAS IDE Settings view, where the other settings live, and how the IDE checks for new IDE releases and HardKAS CLI versions without updating itself.
---

# Settings and updates

## <img src="../../apps/docs/static/img/ide/icons/settings.png" alt="" width="24" height="24" /> Settings

<img src="../../apps/docs/static/img/ide/settings.png" alt="The Settings view" width="352" />

**Settings** (the gear at the bottom of the rail) shows:

| Section | What is there |
| --- | --- |
| **Workspace** | The project folder, its config file ("not found (run hardkas init)" when missing), whether `.hardkas/` exists, and whether the dev-server token is there (it is after `hardkas dev` has run). |
| **Layout** | **Reset panel layout**: puts every view back where it starts. |
| **Updates** | The IDE version, the CLI version in use and where it comes from, the update status, and **Check for updates**. In a folder you have not trusted yet, the IDE does not run the CLI, and the CLI shows as "not checked". |
| **Servers** | The addresses the IDE uses: the IDE server (`127.0.0.1:7421`), HardKAS' dev-server (`localhost:7420`) and the address the IDE's page comes from (`localhost:5173` when you run the IDE from source). |

Other settings live where you use them:

- the environment: **Environment** in the **Servers** view (click the environment name in the status bar to open it), or **Run → Environment**;
- the assistant's provider, model and key: the [Assistant](./assistant.md#settings)'s settings (the sliders button);
- third-party extensions: the switch in the **Installed** tab of [Plugins and extensions](./plugins-and-vsx.md#third-party-extensions-are-off-by-default);
- color themes: [Plugins and extensions](./plugins-and-vsx.md#open-vsx-extensions);
- zoom: **View → Zoom in / Zoom out / Reset zoom** (Ctrl+=, Ctrl+-, Ctrl+0).

## Updates

The IDE checks for updates when a project opens, when you trust its folder, and when you ask: **Help → Check for Updates…**, or **Check for updates** in Settings. It checks two things:

- **The IDE:** the latest stable release of `KasLabDevs/HardKasIDE` on GitHub.
- **The HardKAS CLI:** the version your project uses, against the version the IDE was tested with (1.0.0 for IDE 0.4.0) and the `@hardkas/cli` versions published on npm.

The check sends no project data: it asks GitHub for the latest release and npm for the CLI's version tags. Results are cached for 15 minutes; a check you ask for runs again at once. Offline, it says so and the IDE keeps working.

When something is new, an **Update** button appears in the title bar. Click it for the details:

- **HardKas IDE:** the installed and latest versions, the start of the release notes, **Download installer** (the file for your system and processor: `.exe` or `.msi` on Windows, `.dmg` on macOS, `.AppImage` or `.deb` on Linux) and **Release notes**. Both open in your browser.
- **HardKas CLI:** the version in use and where it comes from, the version the IDE was tested with, and the command that updates it for your package manager (for example `npm install @hardkas/cli@<version>`). **Copy & open Terminal** copies the command and opens a terminal for you to paste it.

**Remind me later** hides this notice until a newer version comes out, or until you check by hand.

The status bar shows the IDE and CLI versions too. A small warning triangle after the CLI version means the project uses another version than the one the IDE was tested with; hover over it for the details.

The IDE never installs anything by itself. To update the IDE, run the new installer. To update the CLI, run the command in a terminal.
