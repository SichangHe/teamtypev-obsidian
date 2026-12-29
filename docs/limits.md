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
- the window in which `teamtypev` runs is closed while you type, or `teamtypev` or the computer crashes: the last text you typed can appear twice
  - not if only the connection to it breaks, with a `teamtypev` new enough to number edits
  - stop it with Control+C instead: then this did not happen in 140 tries
- another plugin changes every line of a note while others type in it: what they typed at that moment can be lost or moved
  - keeping the words and adding `- ` to each line, for example, is mostly fine

Obsidian can stop reacting for a moment
- when another plugin rewrites a large note that was edited a lot since it was opened: up to about 1 s for 80 KB, 3.5 s on a slow Intel Mac; longer for larger notes
