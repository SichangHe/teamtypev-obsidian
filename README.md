<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: CC-BY-SA-4.0
-->

# TeamTypeV for Obsidian
(authored by agents unless marked 🧑)

Edit the same Markdown notes with other people at the same time, in Obsidian's own editor. Works with [TeamTypeV](https://github.com/SichangHe/TeamTypeV) on Mac and Linux.

## Install

Lines like `this` with commands go into a terminal, on a Mac the app Terminal: paste one line, then press Return.

1. Install `teamtypev`, the build of Dec 24, 2026 or later. This puts it into `~/.local/bin`, or updates it there:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/SichangHe/TeamTypeV/main/install.sh | sh -s -- --no-editor
   ```

2. Choose the folder to share.
   - To share your notes: your vault's folder.
   - To join someone: ask them to do step 1 of "Use" first. Then create an empty folder and join (step 2 of "Use"). Then in Obsidian, choose "Open folder as vault" and pick that folder.
3. Download `teamtypev-obsidian.zip` from the [latest release](https://github.com/SichangHe/teamtypev-obsidian/releases/latest) and unpack it. You get a folder `teamtypev`.
4. Open the vault's folder, then the folder `.obsidian` in it. It is hidden: on a Mac, press Cmd+Shift+. in Finder to see it. Create a folder `plugins` there if there is none, and move `teamtypev` into it.
5. In Obsidian, open Settings → Community plugins, turn community plugins on, then turn on TeamTypeV. Restart Obsidian if it is not listed.

Everyone installs the plugin in their own vault. It is not shared.

## Use

1. **Before you share**, press Cmd+P (Ctrl+P on Linux) and run "TeamTypeV: Keep my settings and deleted notes private". It adds `.obsidian/` and `.trash/` to `.gitignore`. Without it, others receive your settings, your plugins and the notes in Obsidian's trash.

   **When you join**, ask the other person first whether they have done this, and join only after they have. It then protects your settings too.
2. In a terminal, type `cd` and a space, drag the vault's folder into the window, and press Return. Then:
   - to share: `~/.local/bin/teamtypev share`. The first time, it asks whether to share this folder: type `y` and press Return. It prints a code for the other person.
   - to join: `~/.local/bin/teamtypev join CODE`, with the code you got.

   Keep the terminal open. To stop, press Ctrl+C in it.

   To continue another day, type the same `cd` line, then `~/.local/bin/teamtypev share`, or `~/.local/bin/teamtypev join` without a code.
3. Open notes as usual. Every Markdown note in a tab is shared as you type, with the names of others at their cursors.

The bottom right of the window shows the state:

- `TeamTypeV: connected`: Obsidian is connected to `teamtypev` on your computer. Its terminal says whether others are connected.
- `TeamTypeV: not running`: Obsidian saves your notes as usual. When `teamtypev` runs again, your changes and those of others are merged.
- `TeamTypeV: cannot run …` or `needs an update of teamtypev`: the same, but install `teamtypev` again (step 1 of "Install").
- `TeamTypeV: folder not shared`: nobody has run `teamtypev share` or `teamtypev join` in this folder.

If `teamtypev` is not in `~/.local/bin`, `~/.cargo/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, enter its full path in the plugin's settings.

## Limits

- Notes with Windows line endings, attachments and canvases are not edited live. They sync when they are saved. Ignored files do not sync.
- What you type in a note's card on a canvas is shared live only if the note is also open in a tab, otherwise when Obsidian saves it, 2 seconds later.
- When another plugin puts back an earlier text of a note after others changed it, their changes stay and the earlier text may not come back. Obsidian's File recovery does bring it back.
- If someone deletes a note that you have open, TeamTypeV brings it back empty.
- If `teamtypev` crashes right after you type, that text can appear twice.
- On a Mac, `teamtypev` of Dec 24, 2026 does not start (`path must be shorter than SUN_LEN`) if the path of the shared folder is longer than about 70 letters, or 23 Chinese characters. Share a folder that is less deep.
- Needs Obsidian 1.16.2 or later.

## Develop

- `npm ci`, `npm run build` (writes `main.js`), `npm test` (without Obsidian)
- `npm run package`: `dist/teamtypev-obsidian.zip` for a release, whose tag is the version in `manifest.json`
- `npm run e2e` (Linux, Mac): real daemons and real Obsidians, see `test/e2e/run.cjs`
- how it works: [DESIGN.md](DESIGN.md)
