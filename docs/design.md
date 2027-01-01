<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: UPL-1.0
-->

# How it works
(authored by agents unless marked 🧑)

protocol: TeamTypeV `book/src/editor-plugin-dev-guide.md` and `docs/decisions/daemon-writes.md`
- client: `teamtypev client` child process, JSON-RPC with `Content-Length` (`src/rpc.ts`)
- every `open` sends `daemonWrites: true`, the daemon rejects anything else
- the plugin ends its client only after all answers came: the daemon can drop the last edits of a client that is gone

shared text (`src/session.ts`, `src/text.ts`)
- one `Doc` per open file, with every CodeMirror editor (`view.editor.cm`) that shows it
- local edit: update listener → one `edit` request per changed place, last place first and at most 100 (`toEdits`), and the same change in the file's other panes
  - positions: line + Unicode code point, while CodeMirror counts UTF-16 units
- remote edit: dispatched to all panes, marked `synced` so that the listener skips it, and outside the undo history
  - one whose revision is not ours is dropped, the daemon sends it anew
  - waits while an input method composes, as changing the text would break the half-typed word
- `Doc.base`: the last text the daemon surely had
  - (re)opening sends `base` as the content, then the difference to the editor's text as edits, so the daemon merges both sides
  - sending the disk's text as content instead would delete what others typed meanwhile
  - an edit without an answer may be in the daemon or not, and the text alone cannot tell: someone else may have typed the same
    - so each edit carries the `session` of its `open` and a number `n`, which the daemon saves with it
    - after a break, `applied` tells the last number it has and ends that session for older connections, as a killed client's edits may still arrive; `base` becomes the text right after that edit (`settleUnanswered`)
    - only if the daemon answers `daemonWriter` with `namedEdits: 1`: an older one ends the connection at an unknown request. With it, such an edit is inserted twice, never lost
  - a file does not tell which edits it holds, so without a daemon `teamtypev save` writes it: see below
- a tab gets a new CodeMirror state for each file; `ViewPlugin.destroy` ends sharing at that moment, before an edit of the old file can reach the new one

tabs (`src/main.ts`)
- `syncTabs` matches shared files to open tabs, on layout changes, new editor states and reconnects
- `lastSavedData` (Obsidian internal): text Obsidian last read or wrote, hence `base` when sharing starts, and set from `base` when it ends
- `loadFileInternal` (Obsidian internal) reloads an editor from disk; for shared editors it does nothing while connected, and merges the disk's changes otherwise (`Session.onDisk`)
- `data` (Obsidian internal): what a tab puts into the other mode on a switch between editing and reading view; kept at the shared text (`refreshTab`), or the switch would send older text to everyone

Obsidian's file operations (`src/adapter.ts`)
- 🧑 "TeamTypeV handles file content changes directly through Obsidian, not through file writes and listening to the disk"
- reading an open shared file returns the editor's text
- writing it is a `save` request: the daemon writes the file
  - a tab's autosave repeats a recent text, so there is nothing to add; `writeData` (Obsidian internal) tells it apart
  - other texts come from programs and may be made from an older text: what they change against the closest recent text is applied to the current one (`mergeInto`)
  - so a program that saves an old text unchanged does not take back what others typed since; File recovery does mean to, and is told apart by its `forceAdd` right after the write (`hookAdapter`)
  - rare flaw: two quick writes of a program with a tiny edit of someone else between them can repeat that edit; the closest text is a guess
  - the search for the closest text has no time limit, or a slow computer would take a wrong one and undo others' changes; quick estimates come first, full comparisons only where needed, and no more after 1,000,000 differing characters
  - Obsidian does not react during the search: see [limits.md](limits.md)
  - tried and dropped, as each lost others' text
    - stopping after 2 s: a slow Intel Mac reached the right text last
    - an estimate that lines up texts differently than the full comparison: it ruled out the right text in short notes
    - matching lines by their number when a program changed all of them: a text with others' new line then looked closest, if the program added one too
- cards: notes shown on a canvas or embedded in another note (`hookCards`)
  - Obsidian tells tabs and cards of the same file each other's text as a whole (`quick-preview`), so the last one wins and drops what the other just typed
  - so the plugin remembers the text each card last showed; what was typed since then is merged as made from it, and the card gets the shared text back
- indexing (`readBinary`) of a shared file reads the shared text too, as cards show what the index read
- changing an existing Markdown file without a tab: `open`, `edit`, `save`, `close`, one at a time per file
- new files, renames, deletions, attachments: Obsidian's own disk code, the daemon notices; the protocol has no requests for them
  - an open file is saved and closed first, then shared again at its new path

without a daemon
- tabs in a folder with `.teamtypev` are managed the same way, so reconnecting needs no special case
- if `teamtypev client` cannot run, or ends before its first answer (no daemon, or one too old), `teamtypev save FILE` saves an open note (`Session.saveOffline`)
  - it gets `base`, the text, a new name for this run, and the names of all edits and runs that TeamTypeV may have or not (`Doc.unanswered`), and merges them into the daemon's own saved history; so nothing is guessed, and a daemon that starts later takes nothing twice
  - the rule, which TeamTypeV sets: "`teamtypev save`" in its `docs/editor-session.md`
  - a run that failed or was killed may have stored the text. So until one succeeds, or a daemon told what it has: `base` stays, Obsidian does not write the file, and changes on the disk do not go into the editors
  - before each run, the plugin keeps `base`, the text and the names in `.teamtypev/obsidian/` (`src/unsaved.ts`), and removes them after a success. An Obsidian that starts later takes up such notes, also those without a tab (`Session.restore`)
    - it first waits until a run that may have outlived Obsidian must have ended: 30 s after its start
    - if the file already has the text, Obsidian wrote it without the plugin, and what was kept is dropped
    - also rewritten before an `open` that sends such text to a daemon, and removed once all is answered
    - if it cannot be kept, as on a full disk, `save` does not run
  - each run needs the texts of all failed ones, so after 20 of them it runs only each 10 min and then ever more rarely (`Doc.retryAt`); the text is kept each time
  - a daemon can refuse such a note, as while Git runs: without a tab it is tried again, as nobody else has the text
  - also when the file changed on disk: the same command merges that
  - the file then has the common text: it becomes `base`, and what it has beyond the text sent goes into the editors
  - a new connection waits until it ended (`Doc.saving`): both settle the same unanswered edits
  - it loads the history at each save, as a daemon does when it starts
  - known from a review, not reproduced: text it brings can disturb an input method that composes, as `mergeDisk` can; unloading the plugin while it runs lets Obsidian write the same text, which could then be there twice
  - `save` and the direct write run one at a time per note, or both bring the daemon the same text
- a note whose last tab closes stays shared until its edits are answered or saved: the daemon may hang and then be killed
- Obsidian waits for the saves of its open tabs when it quits, without a limit; the plugin adds those of closed ones (`Session.saved`)
- notes without a tab are still written to the disk directly: they have no unanswered edits, and a program can change hundreds at once, each of which would load the history

without `teamtypev save` (before January 2027), or in a folder that was never shared, so that TeamTypeV has no text yet
- never shared: `.teamtypev/doc/store` does not exist. TeamTypeV's agent confirmed that `save` looks for it before it stores anything, and that the exception stands in TeamTypeV's docs beside the rule
- Obsidian saves to disk and `base` becomes that text; the daemon takes changes from the disk. It can insert an unanswered edit twice
- once every user has the command, all below can go
- other programs can change the file then: `mergeDisk` merges what changed since `Doc.disk`, or since a later shared text, as the daemon may have written one
  - first `onDisk` tries to connect: if only the connection ended, the daemon goes on writing the file, and merging that by comparing characters mixed up words of both people
  - a daemon that ends can write twice, the second time with one more word of ours: `Doc.diskBases` are the texts it may have had, with what the first write brought; compared with the first write alone, that word looked new and was inserted again
    - noted as the connection ends: `recent` keeps 200 texts, so after much typing without a connection the right one was gone, and the words that the closest one left had more than the disk were deleted
  - a daemon can start or end just as Obsidian saves, and nothing locks the file; still neither can destroy what the other wrote (`changeFile`)
    - a daemon always puts a new file in place of the old one and merges what it displaced; it never writes into a file
    - so Obsidian writes into the file through the handle it read it with: if a daemon replaced it meanwhile, that goes to the displaced file, and reading the path again shows it
    - never wait between reading the file and using it, or an older text arrives after we saved a newer one and seems to delete it
    - all without waiting, so nothing is typed meanwhile; then `base` is only a text that really is on the disk
    - not covered: another program that writes into the same file within the same microseconds
  - which of our texts the daemon had as it wrote is a guess: the newest one from which nothing must be deleted (`DELETION_BY_DAEMON`)
    - before, deleting cost only double, and characters of others' words that ours have too made a too new text look closer: our newest words were deleted or mixed with others'
    - if both type at the same place, others' words with the characters we typed next can still look like ours; only a daemon that keeps the edits' numbers on disk could tell
  - `Doc.disk` is only a text that the editor had too: the daemon may write others' text before it sends it, and if it dies in between, counting that as seen would delete it at the next save
- if a daemon is there but does not answer for 15 s, the save fails; Obsidian says so and keeps the text in its File recovery

Obsidian versions
- `minAppVersion` is the version the tests ran on; the internals above may differ in others, 1.8.10 for one clears the editor before saving it and loses text
- the plugin stays off if one of them is missing

ignored files
- 🧑 ".obsidian in .gitignore, and the plugin ignores gitignored files"
- `.trash/` too: it holds deleted notes
- the daemon decides; a refused file is left to Obsidian until the next connection or change of an ignore file

tests: `test/e2e/scenarios.cjs`, with `strace` on Linux to check that Obsidian never writes shared notes; `.github/workflows/test.yml` runs them on Linux and on Intel and Apple Macs
- `kill` kills `teamtypev` or its client again and again while both type; `KEEP_GOING=1` only counts, for comparing two builds
- `chaos` does random things from both sides for 25 s and checks that each typed word is there exactly once; `SEED=n` repeats a run, though not its timing
