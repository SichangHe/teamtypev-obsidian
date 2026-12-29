// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

// Runs every scenario of `scenarios.cjs`, or those named, in separate processes, `E2E_JOBS` at a time (default: all).
// Usage: OBSIDIAN_DIR=<extracted Obsidian> TEAMTYPEV_BIN=<teamtypev> npm run e2e [-- NAME...]
// Needs `Xvfb` and `strace` on Linux. On a Mac, `OBSIDIAN_DIR` is `Obsidian.app`. Work and logs are in `E2E_DIR/NAME` (default: `data/e2e/NAME`), which must be short on a Mac; not on NFS, which TeamTypeV refuses.
const {spawn} = require("child_process")
const scenarios = require("./scenarios.cjs")
const {world} = require("./world.cjs")

const LIMIT_MS = 240000
const [flag, only] = process.argv.slice(2)
if (flag === "--one") {
    let w
    const done = async (e) => {
        if (e) {
            console.error(e)
            await w?.state()
        }
        w?.end()
        process.exit(e ? 1 : 0)
    }
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => done(new Error(signal)))
    setTimeout(() => done(new Error("scenario took too long")), LIMIT_MS)
    world(only).then((made) => scenarios[only]((w = made))).then(() => done(), done)
} else {
    const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(scenarios)
    const t0 = Date.now()
    const waiting = [...names]
    const one = (name) => new Promise((resolve) => {
        const p = spawn(process.execPath, [__filename, "--one", name], {stdio: ["ignore", "pipe", "pipe"]})
        let out = ""
        for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d))
        p.on("close", (code) => {
            console.log(`${code ? "FAIL" : "ok"} ${name} ${Math.round((Date.now() - t0) / 1000)} s${code ? `\n${out}` : (out.match(/^note: .*/gm) ?? []).map((l) => `\n${l}`).join("")}`)
            resolve(code)
        })
    })
    const worker = async () => {
        let failed = false
        while (waiting.length) failed = !!(await one(waiting.shift())) || failed
        return failed
    }
    Promise.all(Array.from({length: Number(process.env.E2E_JOBS ?? names.length)}, worker)).then((failed) => process.exit(failed.some(Boolean) ? 1 : 0))
}
