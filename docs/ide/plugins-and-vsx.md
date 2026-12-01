---
title: Plugins and extensions
description: Turn on third-party extensions, add HardKAS IDE plugins from a manifest URL, npm or a form, and install color themes, grammars and snippets from Open VSX.
---

# <img src="../../apps/docs/static/img/ide/icons/plugins.png" alt="" width="28" height="28" /> Plugins and extensions

<p>
  <img src="../../apps/docs/static/img/ide/plugins.png" alt="The Plugins view, Installed tab, with third-party extensions off" width="352" />
  <img src="../../apps/docs/static/img/ide/plugins-vsx.png" alt="The Plugins view, Open VSX search" width="352" />
</p>

The **Plugins** view (puzzle icon in the rail, **View → Plugin manager**) has three tabs:

- **Installed**: the **Third-party extensions** switch and the plugins you added.
- **Search**: Open VSX extensions. This tab shows only while third-party extensions are on.
- **Install**: add a plugin.

## Third-party extensions are off by default

Plugins from npm or a URL and Open VSX extensions are code that the HardKas team has not reviewed. The IDE does not install or run them until you turn on **Third-party extensions** at the top of the **Installed** tab. Turning it on asks first; either way the IDE reloads.

While it is off, the **Search** tab is hidden, the **Install** tab offers only the IDE's own example plugins (**Bundled examples**, when there are any), and the plugins and extensions you installed earlier are not loaded. They come back when you turn it on again. The built-in views work either way.

The switch is kept in `~/.hardkas-ide/settings.json` and applies to every project. An AI agent cannot change it.

## IDE plugins

Every part of the IDE is a plugin, but the Plugins view lists only the ones you add. Plugins you add are web pages that the IDE shows in a sandboxed frame, as a side panel or as a tab, and that talk to the IDE through a small message API.

### Adding one

In the **Install** tab, with third-party extensions on:

- **From a manifest URL**: paste the address of a `hardkas-plugin.json`. The address must be public: the IDE refuses `localhost`, loopback and private-network addresses here.
- **From npm**: a package name. The IDE runs `npm install`, without the package's install scripts, into the open project's `.hardkas/ide/plugins`, so it needs an open project in a folder you trust.
- **Manual**: name, display name, page URL, where it shows (side panel or main panel tab) and permissions.

Names are lower case, start with a letter and may hold digits and `-`. The names of built-in plugins are taken.

In **Installed**, each plugin you added has an on/off switch (**Activate** / **Deactivate**) and **Uninstall** (it asks first). Click a plugin to see its location, methods, address, and the permissions it declared and was granted.

### Permissions

A plugin may call some harmless things freely, such as writing to the Console or asking which file is open. For anything else it needs a permission:

- permissions listed in its manifest are granted when you install it, without a question;
- for any other call, the IDE asks: "Plugin "X" wants to call …. Allow?". Your answer is remembered for that plugin until you uninstall it.

Some calls are always refused, whatever a plugin asks for: private keys, accounts, the assistant, the plugin manager, and the account and dev-server token files.

**Watch out:**

- Read a plugin's manifest permissions before you install it: they are granted at once.
- The list of installed plugins is the same for every project, but a plugin installed from npm lives in one project's folder. After you switch project it may fail to load: install it again there.
- **Uninstall** removes the plugin from the IDE but leaves its files in `.hardkas/ide/plugins`.

To write your own plugin, see [docs/plugins.md](https://github.com/KasLabDevs/HardKasIDE/blob/main/docs/plugins.md) in the IDE repository.

## Open VSX extensions

With third-party extensions on, the **Search** tab finds extensions on [Open VSX](https://open-vsx.org), the open registry of VS Code extensions. An empty search shows themes.

The IDE does not run extension code. It uses only the parts that are plain data:

- **color themes**;
- **TextMate grammars**, with the languages and file extensions they declare;
- **snippets**.

Extensions that need code (commands, language servers, debuggers, views, menus, keybindings, settings) are marked "not supported here". Icon themes are not used.

Click the download button to install the latest version (up to 80 MB). An extension with themes and no grammars applies its first theme at once.

Above the search box, the **Search** tab also holds what you installed:

- **Color theme** picks between "HardKas dark (built in)" and your installed themes. **Also recolor the IDE with the theme's workbench colors** (off by default) restyles the whole IDE, not only the editor.
- The **Installed** list gives each extension an on/off switch (**Enable** / **Disable**), **Uninstall** (asks first) and its themes.

Extensions are kept in `~/.hardkas-ide/vsx/` and apply to every project.

**Watch out:** disabling the extension whose theme is in use keeps that theme. Pick another one under **Color theme**, or uninstall the extension.
