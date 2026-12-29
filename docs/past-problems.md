<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: UPL-1.0
-->

# Past problems
(authored by agents unless marked 🧑)

read before you change, test or release the plugin; each: what one saw, why, what to do
- only what no test prevents; attempts at merging that were dropped are in [design.md](design.md), faults that remain in [limits.md](limits.md)

testing
- the tests turned red or green without a change here
  - they download the TeamTypeV release `nightly`, which is replaced in place
  - first compare the date of that release with the last good run
- a new `nightly` was not tested with the plugin
  - tests run only on a push or by hand: run the workflow after a new `nightly`, above all after changes of the daemon's protocol
- `chaos` failed once on an Apple Mac: `activeLeaf.view.editor` was undefined
  - Obsidian itself moves the focus to a canvas card some time after the card starts to be edited, here after the test had chosen a note to type in
  - in a test, wait until the card has the focus; a card that another tab hides never gets it
- `chaos` found text twice once on an Intel Mac: it ended the connection 300 ms after typing, before the daemon's answer (`0c88b0b`)
  - in a test, wait for what must have happened, never for a time

- a fix of one loss brought another, twice (`512723d`, `e9150d6`), found only by hundreds of stops next to the last release under the same load
  - `kill` now records what happened, so replay the recorded case before and after a fix; a green run proves nothing about a rare fault
  - 5 of 32 against 2 of 32 does not tell 2 versions apart
- many runs at once failed with "os error 24" (too many open files), also those of others on the same computer
  - each `teamtypev` and Obsidian watches files, and Linux often allows only 128 inotify instances per user (`fs.inotify.max_user_instances`)
  - at most 8 pairs of Obsidian at once worked (`E2E_JOBS`); do not count runs with this error

releasing
- users of the Mac installer kept the old build after a release
  - `mac-setup/setup.sh` names the address and SHA-256 of one plugin release and one `mac-…` release of TeamTypeV
  - update them after each release (`8f40016`, `59aeee9`)
- a change of the installer reaches users at once
  - they run `setup.sh` straight from `main`, and no workflow here tests it
  - test it on real Intel and Apple Macs from a branch before it reaches `main`

running
- typed text appeared twice after the launcher's window was closed
  - closing sends a hangup (SIGHUP), which ended `teamtypev` before it answered; the launcher now sends an interrupt instead (`633e42b`)
  - a new launcher must also end `teamtypev` as Control+C does
