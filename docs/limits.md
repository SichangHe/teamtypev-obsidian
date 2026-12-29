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
- `teamtypev` crashes right after you type: that text can appear twice
- another plugin changes every line and also the number of lines, in a note of more than about 16 KB: what others typed at that moment stays, but can move to another place

Obsidian can stop reacting for a moment
- when another plugin rewrites a large note that was edited a lot since it was opened: up to about 1 s for 80 KB, 3.5 s on a slow Intel Mac; longer for larger notes
