<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: UPL-1.0
-->

# Known limits
(authored by agents unless marked 🧑)

shared when saved, not as you type
- attachments, canvases, notes with Windows line endings
- a note's card on a canvas, unless the note is also open in a tab
  - Obsidian saves it 2 s after you type

not shared
- files that `.gitignore` or `.teamtypevignore` lists
  - except those that the Git repository of the person sharing tracks: these are shared anyway
- so not Obsidian's settings and plugins either, once `.obsidian/` is listed: everyone adds this plugin to their own vault

text can go wrong
- another plugin puts back an earlier text of a note after others changed it
  - their changes stay, and the earlier text may not come back
  - Obsidian's File recovery does bring it back
- someone deletes a note that you have open: it comes back empty
- `teamtypev` is killed or the computer crashes while you type: the last text you typed can appear twice
  - not with a `teamtypev` that has the command `save` (since January 2027), if Obsidian goes on running or quits normally, also if that command fails and is repeated
  - also if only the connection to it breaks, with a `teamtypev` older than Dec 29, 2026, which does not number edits
  - not if you stop it with Control+C or close its window: 0 of 630 times on Linux, with both people typing very fast
  - if it is killed, a word of others that had just arrived can be lost: once in 206 times
- saving fails without a running `teamtypev`, for example as the disk is full
  - Obsidian says so; the plugin keeps the text in `.teamtypev/obsidian/` and saves it later: at your next change, after 30 s and then ever more rarely, when `teamtypev` runs, or when Obsidian starts again
  - until then the file lacks the text, the note does not show others' changes, and it cannot be renamed or deleted in Obsidian
  - if that never works, turn the plugin off, and Obsidian writes the file itself
  - if the note is gone by then, a message says where the text is
  - text can appear twice if you turn the plugin off, change the note and turn it on again, or if it takes over 30 days
- `teamtypev` ends while you and others type at the same place of a note: a few characters can be lost, doubled or mixed up
  - the plugin must guess from the file which of your last words `teamtypev` had; it is right if others' words differ from yours
- another plugin changes every line of a note while others type in it: what they typed at that moment can be lost or moved
  - keeping the words and adding `- ` to each line, for example, is mostly fine

Obsidian can stop reacting for a moment
- when another plugin rewrites a large note that was edited a lot since it was opened: up to about 1 s for 80 KB, 3.5 s on a slow Intel Mac; longer for larger notes
