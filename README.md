<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: UPL-1.0
-->

# TeamTypeV for Obsidian
(authored by agents unless marked 🧑)

Write in the same Obsidian notes as other people, at the same time. You see their text as they type, and their names at their cursors.

- Each person keeps their own copy of the folder, as normal Markdown files.
- Changes go between your computers through [TeamTypeV](https://github.com/SichangHe/TeamTypeV), a program that runs in a terminal beside Obsidian. Others in the folder can use its plugins for Neovim, VS Code or Emacs instead of Obsidian.
- It works on Mac and Linux, with Obsidian 1.16.2 or later. It is experimental: keep a backup, and read the [known limits](docs/limits.md).

## Get started

Everyone installs `teamtypev`, a command to paste into a terminal (on a Mac, the app Terminal). The same command updates it.

```sh
curl -fsSL https://raw.githubusercontent.com/SichangHe/TeamTypeV/main/install.sh | sh -s -- --no-editor
```

The commands below run in the folder you share. To get there, type `cd` and a space, drag the folder into the terminal, and press Return.

In them, put your own name in place of `Ann`: others see it at your cursor. Give it each time, or they may see `Anonymous`.

### Share your vault

**The other person gets everything in the folder**, attachments included, and what was shared once stays in the shared history. Move private notes out first, and share only with people you trust.

1. [Add the plugin](#add-the-plugin-to-a-vault) to your vault.
2. In Obsidian, press Cmd+P (Ctrl+P on Linux) and run "TeamTypeV: Keep my settings and deleted notes private". **Without this, others receive your Obsidian settings, your plugins and the notes in Obsidian's trash.** It adds `.obsidian/` and `.trash/` to the vault's `.gitignore`.
   - If your vault is a Git repository, also run `git rm -r --cached --ignore-unmatch .obsidian .trash` in it and commit: files that Git tracks are shared even if `.gitignore` lists them. This keeps the files on your disk.
3. In a terminal in the vault's folder, run `~/.local/bin/teamtypev share --username Ann`. The first time, it asks whether to share this folder: type `y` and press Return.
4. Send the other person only the code it prints, such as `3-exodus-brackish`, not the command before it, and keep the terminal open. A code works for one person, once. The next person needs the new code that appears then.

### Join someone's vault

1. Ask them whether they have done step 2 above, and wait until they have. Otherwise you get their settings, and they get yours.
2. Create an empty folder. In a terminal in it, run `~/.local/bin/teamtypev join 3-exodus-brackish --username Ann`, with the code they sent. It asks whether to join from this folder: type `y` and press Return.
3. In Obsidian, choose "Open folder as vault" and pick that folder.
4. [Add the plugin](#add-the-plugin-to-a-vault) to it.

### Every day

Open notes as usual: every Markdown note in a tab is shared as you type. Keep the terminal open, and press Ctrl+C in it to stop.

To continue later, in the same folder as before:

- the person who shared runs `~/.local/bin/teamtypev share --username Ann` and keeps it open
- the others run `~/.local/bin/teamtypev join --username Ann`, without a code

### Stop for good

- Remove the plugin: in Obsidian's settings, under Community plugins, uninstall TeamTypeV.
- Remove `teamtypev`: `rm ~/.local/bin/teamtypev`
- The vault's hidden folder `.teamtypev` holds the shared history and settings. You may delete it once `teamtypev` is stopped: your notes stay, but the history is gone, and you need a new code to join again.

## Add the plugin to a vault

1. Download `teamtypev-obsidian.zip` from the [latest release](https://github.com/SichangHe/teamtypev-obsidian/releases/latest) and unpack it. You get a folder `teamtypev`.
2. Open the vault's folder, then the hidden folder `.obsidian` in it (to see it, press Cmd+Shift+. in Finder on a Mac, or usually Ctrl+H in the file manager on Linux). Create a folder `plugins` there if there is none, and move `teamtypev` into it.
3. In Obsidian, open Settings → Community plugins, turn community plugins on (the button may say "Exit Restricted mode"), then turn on TeamTypeV. Restart Obsidian if it is not listed.

## If it does not work

The bottom right of Obsidian's window shows the state:

| Text | Meaning |
| --- | --- |
| `TeamTypeV: connected` | Obsidian is connected to `teamtypev` on your computer. The terminal says whether others are connected. |
| `TeamTypeV: not running` | Start `teamtypev` as in "Every day". Until then Obsidian saves your notes as usual; afterwards everyone's changes are merged. |
| `TeamTypeV: cannot run …` or `needs an update of teamtypev` | Obsidian saves your notes as usual, but does not share them live. Install `teamtypev` again. If it is in an unusual place, enter its full path in the plugin's settings. |
| `TeamTypeV: folder not shared` | Nobody has run `teamtypev share` or `teamtypev join` in this folder. |

## More

- [Known limits](docs/limits.md): what is not shared live, and rare ways text can go wrong
- [Past problems](docs/past-problems.md): read before you change, test or release the plugin
- [Development](docs/development.md): build, test and release
- [How it works](docs/design.md): the design, for people who change the code
- License: [UPL 1.0](LICENSE). Version 0.2.1 and earlier were released under the AGPL 3.0 or later. The release also contains [@codemirror/merge](https://github.com/codemirror/merge) (MIT).
