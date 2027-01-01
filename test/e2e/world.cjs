// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

// Two real `teamtypev` daemons, sharer `a` and joiner `b`, and real Obsidians with this plugin on their folders.
const assert = require("assert/strict")
const {spawn, spawnSync} = require("child_process")
const fs = require("fs")
const path = require("path")
const {pathToFileURL} = require("url")
const {connect} = require("../cdp.cjs")

const root = path.resolve(__dirname, "../..")
const teamtypev = path.resolve(process.env.TEAMTYPEV_BIN)
const isMac = process.platform === "darwin"
const obsidian = path.resolve(process.env.OBSIDIAN_DIR, isMac ? "Contents/MacOS/Obsidian" : "obsidian")
/** Else a Mac stops a window that is behind another one. */
const UNSEEN_WINDOW = ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(what, f, ms = 20000) {
    let last
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
        try {
            last = await f()
            if (last) return last
        } catch (e) {
            last = e
        }
    }
    throw new Error(`timed out: ${what} (last: ${last})`)
}

/** Another editor on the folder `dir`, which changes one file at a time through the daemon. */
function otherEditor(run, dir) {
    const p = run("other-editor", teamtypev, ["client"], {cwd: dir, stdio: ["pipe", "pipe", "ignore"]})
    const waiting = new Map()
    let [id, seen] = [0, Buffer.alloc(0)]
    p.stdout.on("data", (d) => {
        seen = Buffer.concat([seen, d])
        for (let head; (head = seen.indexOf("\r\n\r\n")) >= 0;) {
            const end = head + 4 + Number(/\d+/.exec(seen.subarray(0, head).toString())[0])
            if (seen.length < end) return
            const m = JSON.parse(seen.subarray(head + 4, end).toString())
            seen = seen.subarray(end)
            if (!m.method) waiting.get(m.id)(m.error ? new Error(m.error.message) : null)
        }
    })
    const request = (method, params) => new Promise((resolve, reject) => {
        const body = JSON.stringify({jsonrpc: "2.0", id: ++id, method, params})
        waiting.set(id, (e) => (e ? reject(e) : resolve()))
        p.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
    })
    return async (file, change) => {
        const uri = pathToFileURL(path.join(dir, file)).href
        const before = fs.readFileSync(path.join(dir, file), "utf8")
        const [x, y] = [before, change(before)].map((t) => Array.from(t))
        let start = 0
        while (start < x.length && start < y.length && x[start] === y[start]) start++
        let same = 0
        while (same < Math.min(x.length, y.length) - start && x[x.length - 1 - same] === y[y.length - 1 - same]) same++
        const at = (n) => {
            const lines = x.slice(0, n).join("").split("\n")
            return {line: lines.length - 1, character: Array.from(lines.at(-1)).length}
        }
        const edit = {range: {start: at(start), end: at(x.length - same)}, replacement: y.slice(start, y.length - same).join("")}
        await Promise.all([
            request("open", {uri, content: before, daemonWrites: true}),
            request("edit", {uri, revision: 0, delta: [edit]}),
            request("save", {uri}),
            request("close", {uri}),
        ])
    }
}

async function world(name) {
    const work = path.join(path.resolve(process.env.E2E_DIR ?? path.join(root, "data/e2e")), name)
    fs.rmSync(work, {recursive: true, force: true})
    const procs = []
    const obsidians = {}
    const run = (log, cmd, args, opts) => {
        const out = fs.openSync(path.join(work, `${log}.log`), "a")
        const p = spawn(cmd, args, {stdio: ["ignore", out, out, ...(opts.extra ?? [])], detached: true, ...opts})
        procs.push(p)
        return p
    }
    const stop = (p, signal = "SIGTERM") => {
        try {
            process.kill(-p.pid, signal)
        } catch {}
    }
    const dir = {a: path.join(work, "a"), b: path.join(work, "b")}
    for (const d of Object.values(dir)) fs.mkdirSync(path.join(d, ".teamtypev"), {recursive: true})
    let display
    if (!isMac) {
        const xvfb = run("xvfb", "Xvfb", ["-displayfd", "3", "-screen", "0", "1280x900x24", "-nolisten", "tcp"], {extra: ["pipe"]})
        display = await new Promise((r) => xvfb.stdio[3].once("data", (d) => r(`:${String(d).trim()}`)))
    }

    const w = {
        work,
        dir,
        stop,
        sleep,
        until,
        read: (who, file) => fs.readFileSync(path.join(dir[who], file), "utf8"),
        exists: (who, file) => fs.existsSync(path.join(dir[who], file)),
        write(who, file, text) {
            fs.mkdirSync(path.dirname(path.join(dir[who], file)), {recursive: true})
            fs.writeFileSync(path.join(dir[who], file), text)
        },
        /** The other person changes a file in an editor of theirs, while anything else happens to it. */
        change: (file, change) => (w.other ??= otherEditor(run, dir.b))(file, change),
        /** A `teamtypev` that runs the shell code `save` for that subcommand. */
        withSave(save) {
            const command = path.join(work, "teamtypev-other-save")
            fs.writeFileSync(command, `#!/bin/sh\nteamtypev='${teamtypev}'\n[ "$1" = save ] && { ${save}; }\nexec "$teamtypev" "$@"\n`, {mode: 0o755})
            return command
        },
        /** One from before it had `save`. */
        withoutSave: () => w.withSave("exit 2"),
        /** The file on both sides, once they agree. */
        same: (what, file, test, ms) =>
            until(what, () => {
                const text = w.read("a", file)
                return text === w.read("b", file) && test(text) && [text]
            }, ms).then(([text]) => text),
        daemon: (who) => run(`daemon-${who}`, teamtypev, who === "a" ? ["share", "--show-secret-address", "--no-join-code", "--username", "甲"] : ["join", "--username", "乙"], {cwd: dir[who]}),
        async share() {
            const daemons = {a: w.daemon("a")}
            const peer = await until("share address", () => /peer=\S+/.exec(fs.readFileSync(path.join(work, "daemon-a.log"), "utf8"))?.[0], 60000)
            w.write("b", ".teamtypev/config", `${peer}\n`)
            daemons.b = w.daemon("b")
            return daemons
        },
        async obsidian(who, command = teamtypev) {
            const plugin = path.join(dir[who], ".obsidian/plugins/teamtypev")
            fs.mkdirSync(plugin, {recursive: true})
            for (const f of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(path.join(root, f), path.join(plugin, f))
            w.write(who, ".obsidian/community-plugins.json", '["teamtypev"]')
            w.write(who, ".obsidian/plugins/teamtypev/data.json", JSON.stringify({command}))
            const cfg = path.join(work, `cfg-${who}`)
            fs.mkdirSync(path.join(cfg, "obsidian"), {recursive: true})
            fs.writeFileSync(path.join(cfg, "obsidian/obsidian.json"), JSON.stringify({vaults: {v: {path: dir[who], ts: 1, open: true}}, updateDisabled: true}))
            const trace = path.join(work, `syscalls-${who}.log`)
            const calls = "openat,rename,renameat,renameat2,unlink,unlinkat,truncate"
            const app = [obsidian, "--remote-debugging-port=0", `--user-data-dir=${path.join(cfg, "obsidian")}`, ...UNSEEN_WINDOW]
            const [cmd, ...args] = isMac ? app : ["strace", "-f", "-qq", "--seccomp-bpf", "-e", `trace=${calls}`, "-o", trace, ...app, "--no-sandbox", "--disable-gpu"]
            const proc = run(`obsidian-${who}`, cmd, args, {env: isMac ? process.env : {...process.env, XDG_CONFIG_HOME: cfg, DISPLAY: display}})
            const c = await until("obsidian window", () => connect(fs.readFileSync(path.join(cfg, "obsidian/DevToolsActivePort"), "utf8").split("\n")[0]), 40000)
            await c.send("Emulation.setFocusEmulationEnabled", {enabled: true})
            // A message may be gone before a slow computer looks for it. Obsidian may load its page twice.
            const logNotices = "(()=>{if(window.__notices)return;window.__notices=[];new MutationObserver(()=>{for(const n of document.querySelectorAll('.notice'))if(!window.__notices.includes(n.innerText))window.__notices.push(n.innerText)}).observe(document,{childList:true,subtree:true})})()"
            // The first start on a slow Intel Mac can take over 20 s; the plugin does not run yet.
            const start = Date.now()
            await until("obsidian ready", () => c.eval(`${logNotices};!!app.plugins && !!app.workspace.layoutReady`), 90000)
            console.log(`note: Obsidian ready after ${Math.round((Date.now() - start) / 1000)} s`)
            // Obsidian asks whether to trust a vault that comes with plugins, the first time.
            if (w.openFirst) await c.eval(`app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(w.openFirst)})).then(()=>1)`)
            await until("trust dialog", () => c.eval("(()=>{const b=[...document.querySelectorAll('.mod-trust-folder button')].find(b=>b.innerText.startsWith('Trust'));b?.click();return !!b||!!app.plugins.plugins.teamtypev})()"))
            await until("plugin loaded", () => c.eval("!!app.plugins.plugins.teamtypev?.session"))
            // For the report of a failure.
            await c.eval(`(()=>{const log=window.__log=[];const note=(k,x)=>log.push(k+" "+x+" "+new Error().stack.split("\\n").slice(3,8).map(l=>l.trim()).join(" < "));
                window.addEventListener("unhandledrejection",(e)=>note("rejected",e.reason?.stack));
                window.addEventListener("error",(e)=>note("error",e.message));
                const s=app.plugins.plugins.teamtypev.session;const {add}=s.refused;const {notice}=s.host;
                s.refused.add=function(p){note("refused",p);return add.call(this,p)};
                s.host.notice=(m)=>{const n=notice(m);note("notice",m+" shown: "+n?.containerEl?.isConnected+", in this window: "+(n?.win===window)+", "+document.visibilityState);return n}})()`)
            await until("dialog closed", () => c.eval("!document.querySelector('.modal-container')"))
            // The dialog has a window of its own on some systems. Nobody gives the main window, the only one used from here on, the focus back;
            // Obsidian would show its messages and dialogs in the other one.
            await c.eval("for(const [k,v] of [['activeWindow',window],['activeDocument',document]])Object.defineProperty(window,k,{configurable:true,get:()=>v,set(){}});1")
            // strace escapes UTF-8 as octal.
            const octal = (s) => Array.from(Buffer.from(s), (b) => (b < 128 ? String.fromCharCode(b) : `\\${b.toString(8)}`)).join("")
            const key = async (key, code, modifiers) => {
                for (const type of ["rawKeyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", {type, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers})
            }
            const o = {
                proc,
                eval: c.eval,
                send: c.send,
                status: () => c.eval("document.querySelector('.status-bar').innerText"),
                connected: () => until(`${who} connected`, async () => (await o.status()).includes("TeamTypeV: connected")),
                notices: () => c.eval("[...document.querySelectorAll('.notice')].map(n=>n.innerText).join('\\n')"),
                /** Also those that are gone. */
                allNotices: () => c.eval("window.__notices.join('\\n')"),
                /** Opens `file` in the tab in front, or a new one, as a click in the file list does. */
                open: (file, where = "false") => c.eval(`app.workspace.getLeaf(${where}).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(file)}), {active:true}).then(()=>1)`),
                shared: (file) => until(`${who} shares ${file}`, () => o.isShared(file)),
                isShared: (file) => c.eval(`!!app.plugins.plugins.teamtypev.session.docs.get(app.vault.adapter.getBasePath()+"/"+${JSON.stringify(file)})?.live`),
                text: () => c.eval("app.workspace.activeEditor.editor.getValue()"),
                cursorTo: (offset) => c.eval(`(()=>{const e=app.workspace.activeEditor.editor;e.focus();e.setCursor(e.offsetToPos(${offset}))})()`),
                cursorToEnd: () => c.eval("(()=>{const e=app.workspace.activeEditor.editor;e.focus();const n=e.lastLine();e.setCursor(n,e.getLine(n).length)})()"),
                /** As from the keyboard. */
                type: (text) => c.send("Input.insertText", {text}),
                undo: () => key("z", 90, isMac ? 4 : 2),
                /** Obsidian's own changes of `file`, from its system calls. Not known on a Mac. */
                diskWrites: isMac ? null : (file) => fs.readFileSync(trace, "utf8").split("\n").filter((l) => l.includes(octal(file)) && /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC|rename|unlink|truncate/.test(l)),
                assertNoDiskWrites(file) {
                    if (!isMac) assert.deepEqual(o.diskWrites(file), [], `Obsidian does not write ${file}`)
                },
                async quit() {
                    await c.eval(`setTimeout(()=>${isMac ? "electron.remote.app.quit()" : "window.close()"},0)&&1`)
                    await until("obsidian quit", () => proc.exitCode !== null || proc.signalCode !== null)
                },
            }
            obsidians[who] = o
            return o
        },
        /** What the plugin and the tabs hold, to explain a failure. */
        async state() {
            for (const f of fs.readdirSync(work).filter((f) => f.startsWith("daemon-"))) console.error(`-- ${f}:\n${fs.readFileSync(path.join(work, f), "utf8").replace(/peer=\S+/g, "peer=…").slice(-2500)}`)
            for (const [who, o] of Object.entries(obsidians)) {
                const state = `(()=>{const s=app.plugins.plugins.teamtypev?.session;const tabs=[];app.workspace.iterateAllLeaves(l=>{const v=l.view;if(v.editor)tabs.push({file:v.file?.path,shared:s?.pathOf(v.editor.cm),disk:v.lastSavedData,text:v.editor.getValue()})});return JSON.stringify({connected:!!s?.rpc,refused:[...s?.refused??[]],moving:[...s?.moving??[]],queues:[...s?.queues.keys()??[]],tabs,notices:window.__notices,log:window.__log},null,1)})()`
                console.error(`-- ${who}:`, await Promise.race([o.eval(state), sleep(2000)]).catch((e) => e.message))
            }
        },
        end() {
            procs.forEach((p) => stop(p, "SIGKILL"))
            // A scenario may have failed while it was read-only.
            fs.chmodSync(dir.a, 0o755)
        },
    }
    return w
}
/** TeamTypeV has `save` since January 2027. */
const hasSave = spawnSync(teamtypev, ["save", "--help"]).status === 0
module.exports = {world, hasSave}
