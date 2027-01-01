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
- a new `nightly` is tested with the plugin the day after (`releases.yml`), not before it is published
- `chaos` failed once on an Apple Mac: `activeLeaf.view.editor` was undefined
  - Obsidian itself moves the focus to a canvas card some time after the card starts to be edited, here after the test had chosen a note to type in
  - in a test, wait until the card has the focus; a card that another tab hides never gets it
- `chaos` found text twice once on an Intel Mac: it ended the connection 300 ms after typing, before the daemon's answer (`0c88b0b`)
  - in a test, wait for what must have happened, never for a time

- a fix of one loss brought another, twice (`512723d`, `e9150d6`), found only by hundreds of stops next to the last release under the same load
  - `kill` now records what happened, so replay the recorded case before and after a fix; a green run proves nothing about a rare fault
  - 5 of 32 against 2 of 32 does not tell 2 versions apart
- a fix seemed not to work twice: the test ran an old `main.js`, as `npm run e2e` does not build
  - run `npm run build` after every change, also in a copy broken on purpose
- a test of the unanswered edit passed with the unfixed plugin too
  - a daemon recognises the edit if the file, or its last written file, already has it
  - `quitting` forces the real case: the folder is read-only while the daemon takes the edit, and another person types inside it; `daemon-a.log` tells a refused write only once, so read what the daemon sends instead
  - random kills did not show the fault: 0 in 62 with the unfixed plugin
- many runs at once failed with "os error 24" (too many open files), also those of others on the same computer
  - each `teamtypev` and Obsidian watches files, and Linux often allows only 128 inotify instances per user (`fs.inotify.max_user_instances`)
  - at most 8 pairs of Obsidian at once worked (`E2E_JOBS`); do not count runs with this error
- `failedSaves` failed once: a save still running when the test moved `Doc.retryAt` to now ended later and put the retry off again
  - use `retryNow`, which first waits until nothing is being saved
- saving without a daemon failed for ever in a folder that was never shared: `teamtypev save` ends with 1 there, as after a real failure
  - only `offline` and `unusable` showed it: run all scenarios, not just those for the command you change
- a note that a daemon refused once and took later stayed in `Session.refused`, so Obsidian wrote over another program's line; now a successful `open` removes it
- a broken plugin that fails a test proves something only if the right plugin passes it: the first version of `failedSavesRefused` failed with both

releasing
- `releases.yml` fails until `mac-setup/setup.sh` names the newest plugin and `mac-…` release: update it with each release
- a change of the installer reaches users at once
  - they run `setup.sh` straight from `main`; `test/installer.sh` tests only its downloads
  - test it on real Intel and Apple Macs from a branch before it reaches `main`

running
- typed text appeared twice after the launcher's window was closed
  - closing sends a hangup (SIGHUP), which ended `teamtypev` before it answered; the launcher now sends an interrupt instead (`633e42b`)
  - a new launcher must also end `teamtypev` as Control+C does
