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
