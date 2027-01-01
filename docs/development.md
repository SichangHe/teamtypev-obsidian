<!--
SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>

SPDX-License-Identifier: UPL-1.0
-->

# Development
(authored by agents unless marked 🧑)

read [past problems](past-problems.md) first

needs Node 22; first run `npm ci`
- `npm run build`: checks types, writes `main.js`
- `npm test`: text functions only, without Obsidian
- to try a build: copy `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/teamtypev` of a test vault

end-to-end tests: real `teamtypev` and real Obsidian, on Linux or Mac
- `OBSIDIAN_DIR=<extracted Obsidian> TEAMTYPEV_BIN=<teamtypev> npm run e2e [-- SCENARIO...]`
- requirements and options: top of `test/e2e/run.cjs`
- scenarios: `test/e2e/scenarios.cjs`
- `chaos` acts at random: `SEED=<n>` repeats the choices, not the timing; the workflow has an input for it
- a new `Date.now` in `test/text.test.ts` lets an hour pass at each look, so merging that depends on time fails on any computer
- `quitting`, `returning` and those named `failedSaves…` skip themselves if `teamtypev` has no `save`; for a `teamtypev` that is not released, build it from TeamTypeV's `main` (`cargo build --release --bin teamtypev`)
- GitHub runs them on each push, on Linux and on Intel and Apple Macs: `.github/workflows/test.yml`

release
- **not now**: `main` uses `teamtypev save`, which no nightly has yet, so the plugin is untested with it on Macs
- set the same version in `manifest.json` and `package.json`
- `npm run package` writes `dist/teamtypev-obsidian.zip`
- attach it, `main.js`, `manifest.json` and `styles.css` to a GitHub release whose tag is that version

code: `src/`
- `main.ts`: plugin, tabs, settings, state shown at the bottom right
- `session.ts`: shared text of each open note
- `adapter.ts`: Obsidian's reads and writes of shared notes
- `text.ts`: positions, differences and merging
- `unsaved.ts`: text on the disk that `teamtypev save` could not save yet
- `cursors.ts`: others' cursors
- `rpc.ts`: connection to `teamtypev client`
- why it is built this way: [design.md](design.md)
