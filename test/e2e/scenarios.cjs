// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

const assert = require("assert/strict")
const fs = require("fs")
const path = require("path")
const {record} = require("./record.cjs")
const {hasSave} = require("./world.cjs")

const NOTE = "第一章.md"
const START = "第一章\n\n你好，世界。\n"
const count = (text, part) => text.split(part).length - 1

/** Shares `files`, with Obsidian on side `a` and the settings folder ignored. */
async function begin(w, files, who = ["a"], command = undefined) {
    w.write("a", ".gitignore", ".obsidian/\n.trash/\n")
    for (const [file, text] of Object.entries(files)) w.write("a", file, text)
    const daemons = await w.share()
    await w.until("joined", () => Object.keys(files).every((f) => w.exists("b", f)))
    const [a, b] = await Promise.all(who.map((side) => w.obsidian(side, command)))
    await Promise.all([a, b].map((o) => o?.connected()))
    return {daemons, a, b}
}

/**
 * `teamtypev save` fails or is killed in each way, before, while or after it stores the text, and is run again with a newer text, while another
 * program writes the file too. Then `end` lets the text be saved; each word must be there once, on both sides.
 * Before it, the daemon was killed while it had an edit whose answer never came.
 */
async function failing(w, end) {
    if (!hasSave) return console.log("note: skipped, this teamtypev has no `save`")
    const how = path.join(w.work, "how")
    const save = (code) => fs.writeFileSync(how, code)
    const good = 'exec "$teamtypev" "$@"'
    save(good)
    const command = w.withSave(`. '${how}'`)
    const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], command)
    const session = "app.plugins.plugins.teamtypev.session"
    await a.open(NOTE)
    await a.shared(NOTE)
    await a.cursorTo(0)
    await a.eval(`${session}.rpc.proc.stdout.removeAllListeners("data").resume()&&1`)
    let text = `未答；${START}`
    await a.type("未答；")
    await w.until("the daemon has it", () => w.read("b", NOTE) === text)
    w.stop(daemons.a, "SIGKILL")
    let own = "未答；"
    const ways = {
        stored: '"$teamtypev" "$@"; kill -9 $$',
        "stored, not written": `chmod 555 '${w.dir.a}'; "$teamtypev" "$@"; code=$?; chmod 755 '${w.dir.a}'; exit $code`,
        "never started": "kill -9 $$",
        "cut off": '"$teamtypev" "$@" & sleep 0.1; kill -9 $!; exit 1',
    }
    const failed = (what) => w.until(what, () => a.eval(`(()=>{const [d]=${session}.docs.values();const last=d.unanswered.at(-1);return !d.saving&&!!last?.isRun&&last.text.eq(d.text)})()`))
    for (const [way, code] of Object.entries(ways)) {
        save(code)
        await a.type(`${way}；`)
        own += `${way}；`
        await failed(way)
    }
    // Back to the text before the last failure.
    await a.type("误")
    await failed("one more")
    await a.eval(`(()=>{const e=app.workspace.activeEditor.editor;const n=${own.length};e.replaceRange("",e.offsetToPos(n),e.offsetToPos(n+1))})()`)
    await failed("taken back")
    fs.appendFileSync(path.join(w.dir.a, NOTE), "丙；\n")
    await w.change(NOTE, (t) => `${t}乙；\n`)
    const isWhole = (t) => t.startsWith(`${own}${START}`) && count(t, "乙；\n") === 1 && count(t, "丙；\n") === 1 && t.length === own.length + START.length + 6
    await end({a, daemons, save, good, command, hasOwn: () => w.read("a", NOTE) === `${own}${START}丙；\n`})
    daemons.a ??= w.daemon("a")
    await w.same("each word once", NOTE, isWhole, 60000)
    await w.sleep(1500)
    assert.ok(isWhole(w.read("a", NOTE)), w.read("a", NOTE))
    assert.ok(!fs.readdirSync(path.join(w.dir.a, ".teamtypev/obsidian")).length, "nothing is kept any more")
}

/** Has the plugin retry now instead of in some minutes, once no save runs that would put it off again. */
const retryNow = (w, a) => w.until("retry", () => a.eval(`(()=>{const s=app.plugins.plugins.teamtypev.session;const docs=[...s.docs.values()];
    if(s.saves.size||docs.some((d)=>d.saving))return false;for(const d of docs)d.retryAt=0;return true})()`))

module.exports = {
    /** One person in Obsidian, the other changing the file on disk. */
    async typing(w) {
        const {a} = await begin(w, {[NOTE]: START})
        // Control: the trace does see Obsidian write an ignored file, which is not shared.
        await a.eval(`app.vault.adapter.write(".obsidian/control.json", "{}").then(()=>1)`)
        if (a.diskWrites) await w.until("control write seen", () => a.diskWrites("control.json").length)
        await a.open(NOTE)
        await a.shared(NOTE)
        w.write("b", NOTE, `${START}远程😀一行\n`)
        await w.until("remote edit in editor", async () => (await a.text()).endsWith("远程😀一行\n"))
        await a.cursorTo(0)
        await a.type("本地😀")
        await w.same("local edit on both disks", NOTE, (t) => t.startsWith("本地😀第"))
        await a.undo()
        await w.same("undo takes back only the local edit", NOTE, (t) => t === `${START}远程😀一行\n`)

        // Several cursors make several changes at once.
        await a.eval(`app.workspace.activeEditor.editor.cm.dispatch({changes:[{from:0,insert:"【"},{from:5,insert:"】"},{from:8,to:9,insert:"😀您"}]})`)
        const multi = await a.text()
        await w.same("several changes at once", NOTE, (t) => t === multi)

        for (let i = 0; i < 20; i++) {
            await a.cursorToEnd()
            await a.type(`甲${i}；`)
            if (i === 5) await w.change(NOTE, (t) => `乙开头\n${t}`)
        }
        const settled = await w.same("concurrent edits converge", NOTE, (t) => t.startsWith("乙开头\n") && t.includes("甲19；"))
        for (let i = 0; i < 20; i++) assert.equal(count(settled, `甲${i}；`), 1, `甲${i} is there once`)
        // The daemon writes the file before it tells the editor.
        await w.until("editor has it too", async () => (await a.text()) === settled)
        await w.sleep(3000) // Obsidian's autosave comes after 2 s
        assert.equal(w.read("a", NOTE), settled)

        // A program, such as another plugin, changes the open note.
        await a.eval(`app.vault.process(app.workspace.getActiveFile(), (t) => "程序\\n" + t).then(()=>1)`)
        await w.same("change by a program", NOTE, (t) => t === `程序\n${settled}`)
        await w.until("editor has it too", async () => (await a.text()) === `程序\n${settled}`)
        a.assertNoDiskWrites(NOTE)
        assert.equal(await a.notices(), "")
    },

    /** Both in Obsidian. */
    async together(w) {
        const {a, b} = await begin(w, {[NOTE]: START}, ["a", "b"])
        for (const o of [a, b]) {
            await o.open(NOTE)
            await o.shared(NOTE)
        }
        await a.cursorTo(3)
        await b.cursorTo(START.length)
        const label = (o) => o.eval("document.querySelector('.teamtypev-caret-label')?.textContent")
        await a.type("甲")
        await b.type("乙")
        await w.until("named cursors", async () => (await label(a)) === "乙" && (await label(b)) === "甲")
        const typeAll = async (o, mark) => {
            for (let i = 0; i < 40; i++) await o.type(`${mark}${i}；`)
        }
        await Promise.all([typeAll(a, "左"), typeAll(b, "右")])
        const text = await w.same("both typed", NOTE, (t) => t.includes("左39；") && t.includes("右39；"))
        await w.until("same in both editors", async () => (await a.text()) === text && (await b.text()) === text)
        for (let i = 0; i < 40; i++) for (const m of ["左", "右"]) assert.equal(count(text, `${m}${i}；`), 1, `${m}${i} is there once`)
        for (let i = 0; i < 10; i++) await a.undo()
        await w.sleep(500)
        await w.same("undo leaves the other's text", NOTE, (t) => count(t, "右") === 40 && count(t, "左") < 40)

        // An input method keeps its half-typed word while the other types.
        await a.cursorTo(0)
        await a.send("Input.imeSetComposition", {text: "nihao", selectionStart: 5, selectionEnd: 5})
        await b.type("输入法期间")
        await w.sleep(700)
        assert.equal(await a.eval("app.workspace.activeEditor.editor.cm.composing"), true, "still composing")
        await a.send("Input.imeSetComposition", {text: "nihaoa", selectionStart: 6, selectionEnd: 6})
        await a.type("你好啊")
        const composed = await w.same("composed word and the other's text", NOTE, (t) => t.startsWith("你好啊") && t.includes("输入法期间"))
        assert.ok(!composed.includes("nihao"))
        await w.until("same in both editors", async () => (await a.text()) === composed && (await b.text()) === composed)
        await b.eval("app.plugins.disablePlugin('teamtypev').then(()=>1)")
        await b.cursorTo(0)
        await b.type("插件关")
        await w.same("editing goes on without the plugin", NOTE, (t) => t.startsWith("插件关你好啊"))
        assert.equal((await a.notices()) + (await b.notices()), "")
    },

    /** Tabs, panes and reading view. */
    async tabs(w) {
        const {a} = await begin(w, {"一.md": "一\n", "二.md": "二\n"})
        await a.open("一.md")
        await a.shared("一.md")
        // One tab going back and forth while the other person changes both notes.
        for (let i = 0; i < 12; i++) {
            const [here, there] = i % 2 ? ["二.md", "一.md"] : ["一.md", "二.md"]
            await w.change(here, (t) => `${t}乙${i}\n`)
            await a.type(`甲${i}；`)
            await w.sleep(i * 15)
            await a.open(there)
        }
        for (const [i, file] of ["一.md", "二.md"].entries()) {
            const mine = [0, 1, 2, 3, 4, 5].map((k) => `乙${k * 2 + i}\n`)
            const text = await w.same(`all of ${file}`, file, (t) => mine.every((m) => t.includes(m)))
            for (const k of [0, 1, 2, 3, 4, 5]) for (const m of [mine[k], `甲${k * 2 + i}；`]) assert.equal(count(text, m), 1, `${m} once in ${file}: ${text}`)
            assert.ok(!text.includes(i ? "一\n" : "二\n"), "notes do not mix")
        }

        // Reading for a moment, while the other person writes, then back to editing.
        const mode = (m) => a.eval(`(()=>{const l=app.workspace.activeLeaf;const s=l.getViewState();s.state.mode='${m}';return l.setViewState(s).then(()=>1)})()`)
        for (const [i, wait] of [0, 30, 1500].entries()) {
            await mode("preview")
            await w.change("一.md", (t) => `${t}默读${i}\n`)
            await w.until("arrived", async () => (await a.text()).includes(`默读${i}\n`))
            await w.sleep(wait)
            await mode("source")
            await w.sleep(200)
            await w.same("back from reading view", "一.md", (t) => count(t, `默读${i}\n`) === 1)
        }

        // A program changes the note under a reading view.
        await mode("preview")
        await a.eval(`app.vault.process(app.vault.getAbstractFileByPath("一.md"), (t) => t + "程序\\n").then(()=>1)`)
        await mode("source")
        await w.sleep(200)
        await w.same("program under reading view", "一.md", (t) => t.endsWith("程序\n"))

        // Two panes with one note.
        await a.open("一.md")
        await a.open("一.md", "'split'")
        await a.shared("一.md")
        const panes = () => a.eval("app.workspace.getLeavesOfType('markdown').map(l=>l.view.editor.getValue())")
        await a.cursorTo(0)
        for (let i = 0; i < 10; i++) {
            await a.type(`窗${i}；`)
            if (i === 4) await w.change("一.md", (t) => `${t}乙窗\n`)
        }
        const split = await w.same("two panes", "一.md", (t) => t.includes("窗9；") && t.includes("乙窗\n"))
        for (let i = 0; i < 10; i++) assert.equal(count(split, `窗${i}；`), 1)
        await w.until("panes agree", async () => (await panes()).every((t) => t === split))
        await w.sleep(2500)
        assert.deepEqual([...new Set(await panes())], [split])

        // Reading view shows what others type, and its checkboxes work.
        await mode("preview")
        w.write("b", "一.md", `${split}\n- [ ] 乙的任务\n`)
        const task = ".workspace-leaf.mod-active .markdown-reading-view .task-list-item"
        await w.until("reading view follows", () => a.eval(`document.querySelector(${JSON.stringify(task)})?.innerText.includes('乙的任务')`))
        await a.eval(`document.querySelector(${JSON.stringify(`${task} input`)}).click()`)
        const ticked = await w.same("checkbox", "一.md", (t) => t === `${split}\n- [x] 乙的任务\n`)
        // Quick changes by the other person reach the reading view, the pane beside it, and the editor after it.
        for (let i = 0; i < 15; i++) await w.change("一.md", (t) => `${t}读${i}；`)
        const all = `${ticked}${Array.from({length: 15}, (_, i) => `读${i}；`).join("")}`
        await w.same("beside a reading view", "一.md", (t) => t === all)
        await w.change("一.md", (t) => `${t}切换`)
        await w.until("shown", async () => (await panes()).every((t) => t.endsWith("切换")))
        await mode("source")
        await w.sleep(2500)
        await w.same("back to editing", "一.md", (t) => t === `${all}切换`)
        assert.deepEqual([...new Set(await panes())], [`${all}切换`])

        for (const file of ["一.md", "二.md"]) a.assertNoDiskWrites(file)
        await a.eval("app.workspace.detachLeavesOfType('markdown')")
        await w.until("closed", async () => !(await a.isShared("一.md")))
        w.write("b", "一.md", "结束\n")
        await w.same("closed file still syncs", "一.md", (t) => t === "结束\n")
        assert.equal(await a.notices(), "")
    },

    /** The connection or the daemon goes away. */
    async offline(w) {
        w.write("a", ".gitignore", ".obsidian/\n.trash/\n")
        w.write("a", NOTE, START)
        // Obsidian starts first, in a folder that is not shared yet.
        const a = await w.obsidian("a")
        await a.open(NOTE)
        await a.cursorTo(0)
        await a.type("开始前")
        await w.until("saved without a daemon", () => w.read("a", NOTE).startsWith("开始前第"))
        await a.type("未保存")
        const daemons = await w.share()
        await a.connected()
        await a.shared(NOTE)
        await w.until("joined", () => w.exists("b", NOTE))
        await w.same("text from before", NOTE, (t) => t.startsWith("开始前未保存第"))

        // Only the connection ends: both sides go on editing.
        const type = async (text) => {
            await a.cursorTo(0)
            await a.type(text)
        }
        await a.eval("app.plugins.plugins.teamtypev.session.rpc.proc.kill()")
        await type("断线一")
        await w.change(NOTE, (t) => `${t}乙一\n`)
        await a.connected()
        const first = await w.same("reconnected", NOTE, (t) => t.includes("断线一") && t.includes("乙一\n"))
        assert.deepEqual([count(first, "断线一"), count(first, "乙一"), count(first, "开始前未保存")], [1, 1, 1])

        // The daemon stops: Obsidian saves the file itself, at both ends of the note, while the other edits the middle.
        w.stop(daemons.a, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        await type("断线二")
        await a.cursorToEnd()
        await a.type("断线三")
        await w.change(NOTE, (t) => t.replace("你好", "你们好"))
        await w.until("saved by Obsidian", () => w.read("a", NOTE).includes("断线三"))
        await type("断线四")
        // Another program changes the file under the text that is not saved yet.
        w.write("a", NOTE, `${w.read("a", NOTE)}外部`)
        await w.until("shown and saved", async () => (await a.text()).endsWith("断线三外部") && w.read("a", NOTE).startsWith("断线四") && w.read("a", NOTE).endsWith("外部"))
        daemons.a = w.daemon("a")
        await a.connected()
        const second = await w.same("daemon back", NOTE, (t) => t.includes("断线四") && t.includes("你们好"), 60000)
        assert.equal(second, `断线四断线二${first.replace("你好", "你们好")}断线三外部`)
        await w.until("editor too", async () => (await a.text()) === second)

        // Quitting right after typing.
        await type("最后")
        await a.quit()
        await w.same("last words", NOTE, (t) => t === `最后${second}`)
    },

    /** Operations on files. */
    async files(w) {
        const {a} = await begin(w, {"开.md": "开\n", "关.md": "关\n", "夹/内.md": "内\n", "删.md": "删\n", "远删.md": "远删\n", "win.md": "a\r\nb\r\n"})
        const file = (p) => `app.vault.getAbstractFileByPath(${JSON.stringify(p)})`
        const vault = (call) => a.eval(`app.vault.${call}.then((r)=>r?.path??1)`)
        // Notes without a tab: changed through the daemon.
        await vault(`modify(${file("关.md")}, "关了\\n")`)
        await w.same("modified", "关.md", (t) => t === "关了\n")
        await vault(`process(${file("关.md")}, (t) => t + "加\\n")`)
        await w.same("processed", "关.md", (t) => t === "关了\n加\n")
        a.assertNoDiskWrites("关.md")

        assert.equal(await vault(`create("新.md", "内容😀")`), "新.md")
        await w.same("created", "新.md", (t) => t === "内容😀")
        await vault(`createBinary("图.png", new Uint8Array([0, 255, 128]).buffer)`)
        await w.until("attachment", () => fs.readFileSync(path.join(w.dir.b, "图.png")).equals(Buffer.from([0, 255, 128])))

        // Renaming the open note and its folder, with text typed a moment ago.
        await a.open("开.md")
        await a.shared("开.md")
        await a.cursorTo(0)
        await a.type("改名前")
        await a.eval(`app.fileManager.renameFile(${file("开.md")}, "夹/改名.md").then(()=>1)`)
        await a.shared("夹/改名.md")
        await a.type("改名后")
        await w.same("renamed", "夹/改名.md", (t) => t === "改名前改名后开\n")
        await w.until("old name gone", () => !w.exists("b", "开.md"))
        await a.eval(`app.fileManager.renameFile(${file("夹")}, "夹二").then(()=>1)`)
        await a.shared("夹二/改名.md")
        await a.type("！")
        await w.same("folder renamed", "夹二/改名.md", (t) => t === "改名前改名后！开\n")
        await w.same("other file in it", "夹二/内.md", (t) => t === "内\n")

        // Deleted notes stay deleted.
        await a.open("删.md")
        await a.shared("删.md")
        await a.type("删前")
        await vault(`trash(${file("删.md")}, false)`)
        fs.unlinkSync(path.join(w.dir.b, "远删.md"))
        await w.until("deleted on both sides", () => ["a", "b"].every((who) => !w.exists(who, "删.md") && !w.exists(who, "远删.md")))
        await w.sleep(4000)
        for (const f of ["删.md", "远删.md"]) for (const who of ["a", "b"]) assert.equal(w.exists(who, f), false, `${f} stays deleted for ${who}`)
        assert.equal(await a.notices(), "")

        // Windows line endings: edited through the disk, with a message.
        await a.open("win.md", "'tab'")
        await w.until("message", async () => (await a.allNotices()).includes("Windows line endings"))
        await a.cursorTo(0)
        await a.type("行")
        await w.same("still syncs", "win.md", (t) => t.startsWith("行a"))
    },

    /** Programs and canvas cards write whole notes, made from texts that others have changed since. */
    async programs(w) {
        w.openFirst = NOTE
        const {a} = await begin(w, {[NOTE]: `- [ ] 任务\n${START}`, "关.md": START, "板.canvas": JSON.stringify({nodes: [{id: "1", type: "file", file: NOTE, x: 0, y: 0, width: 500, height: 500}], edges: []})})
        // The tab is older than the plugin, as after turning the plugin on.
        await a.shared(NOTE)
        const file = (p) => `app.vault.getAbstractFileByPath(${JSON.stringify(p)})`
        // Ticking and unticking at once: the second text is one that the note had a moment ago.
        await a.eval(`(async()=>{const f=${file(NOTE)};await app.vault.process(f,t=>t.replace("[ ]","[x]"));await app.vault.process(f,t=>t.replace("[x]","[ ]"))})()`)
        await w.same("unticked", NOTE, (t) => t === `- [ ] 任务\n${START}`)
        // Two programs at once.
        await a.eval(`Promise.all(["一","二","三"].flatMap(x=>[${JSON.stringify(NOTE)},"关.md"].map(p=>app.vault.process(app.vault.getAbstractFileByPath(p),t=>t+x+"\\n")))).then(()=>1)`)
        for (const f of [NOTE, "关.md"]) await w.same(`all three in ${f}`, f, (t) => t.endsWith("一\n二\n三\n"))
        // A program reads, others type, the program writes.
        for (const f of [NOTE, "关.md"]) {
            await a.eval(`app.vault.read(${file(f)}).then(t=>{window.__read=t})`)
            await w.change(f, (t) => t.replace("世界", "世界和平"))
            await w.same("the other's change", f, (t) => t.includes("世界和平"))
            await a.eval(`app.vault.modify(${file(f)}, window.__read+"程序\\n").then(()=>1)`)
            await w.same(`both changes in ${f}`, f, (t) => count(t, "世界和平") === 1 && t.endsWith("三\n程序\n"))
            // It saves what it read, unchanged, long after, when others and this person wrote more.
            await a.eval(`(async()=>{for(let i=0;i<${f === NOTE ? 250 : 20};i++)await app.vault.process(${file(f)},t=>t+i%10)})()`)
            const now = await w.same("before", f, () => true)
            await a.eval(`app.vault.modify(${file(f)}, window.__read).then(()=>1)`)
            await w.sleep(1000)
            await w.same(`others' text stays in ${f}`, f, (t) => t === now)
            // Keeping a copy, as Obsidian does before it might lose one, changes nothing.
            await a.eval(`(async()=>{const f=${file(f)};const t=await app.vault.read(f);await app.vault.modify(f,t);setTimeout(()=>app.internalPlugins.getEnabledPluginById("file-recovery").forceAdd(f.path,t),50)})()`)
            await w.change(f, (t) => `${t}乙又写\n`)
            await w.sleep(1000)
            await w.same("a copy changes nothing", f, (t) => t === `${now}乙又写\n`)
            // File recovery brings that version back, though the note has changed often since.
            await a.eval(`(async()=>{const r=app.internalPlugins.getEnabledPluginById("file-recovery");await r.forceAdd(${JSON.stringify(f)},window.__read);r.openModal(${JSON.stringify(f)})})()`)
            await w.until("version shown", () => a.eval(`document.querySelector(".modal textarea.file-recovery-text")?.value===window.__read`))
            await w.until("restore button", () => a.eval(`(()=>{const b=[...document.querySelectorAll(".modal button")].find(b=>/restore/i.test(b.innerText));b?.click();return !!b})()`))
            await w.same(`older version of ${f}`, f, (t) => t === `${f === NOTE ? "- [ ] 任务\n" : ""}${START}一\n二\n三\n`)
            await a.send("Input.dispatchKeyEvent", {type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27})
            await w.until("closed", () => a.eval(`!document.querySelector(".modal-container")`))
        }
        // A canvas card with the note, edited while the other person types.
        await a.open("板.canvas", "'split'")
        const node = "[...app.workspace.getLeavesOfType('canvas')[0].view.canvas.nodes.values()][0]"
        await w.until("card", () => a.eval(`!!${node}?.child?.file`))
        await a.eval(`${node}.startEditing()`)
        const card = `${node}.child.editMode.editor`
        await w.until("card editor", () => a.eval(`!!${card}`))
        await a.eval(`${card}.replaceRange("卡片很长的一段话", {line: 0, ch: 6})`)
        await w.change(NOTE, (t) => `${t}乙同时\n`)
        await w.same("card and the other's text", NOTE, (t) => count(t, "卡片") === 1 && count(t, "乙同时") === 1)
        // The card, still dirty, saves again from its old text.
        await a.eval(`${card}.replaceRange("再", {line: 0, ch: 6})`)
        await a.eval(`(async()=>{const c=${node}.child;c.dirty=true;await c.save(c.editMode.editor.getValue(),true)})().then(()=>1)`)
        await w.same("second save of the card", NOTE, (t) => count(t, "再卡片") === 1 && count(t, "乙同时") === 1)
        await w.sleep(2500)
        // Correcting a typo in the card, and typing there beside a reading view while the other person writes.
        for (const [from, to] of [["", "teh"], ["teh", "te"], ["te", "t"], ["t", "th"], ["th", "the "]]) {
            await a.eval(`${card}.replaceRange(${JSON.stringify(to)}, {line: 0, ch: 6}, {line: 0, ch: ${6 + from.length}})`)
            await w.sleep(30)
        }
        await w.same("typo corrected", NOTE, (t) => t.startsWith("- [ ] the 再卡片"))
        await a.eval("(()=>{const l=app.workspace.getLeavesOfType('markdown')[0];const s=l.getViewState();s.state.mode='preview';return l.setViewState(s).then(()=>1)})()")
        for (let i = 0; i < 6; i++) {
            await a.eval(`${card}.replaceRange("读${i}", {line: 0, ch: 6})`)
            await w.change(NOTE, (t) => `${t}旁${i}\n`)
        }
        await w.sleep(2500)
        await w.same("card beside a reading view", NOTE, (t) => [0, 1, 2, 3, 4, 5].every((i) => count(t, `读${i}`) === 1 && count(t, `旁${i}`) === 1))
        const text = await w.same("still both", NOTE, (t) => count(t, "卡片") === 1 && count(t, "乙同时") === 1)
        assert.equal(await a.eval("app.workspace.getLeavesOfType('markdown')[0].view.editor.getValue()"), text)
        a.assertNoDiskWrites("关.md")
    },

    /** A folder shared before, on a computer where `teamtypev` is missing or too old. */
    async unusable(w) {
        w.write("a", ".teamtypev/config", "")
        w.write("a", NOTE, START)
        w.write("a", "关.md", START)
        const a = await w.obsidian("a")
        for (const [command, status] of [["no-such-teamtypev", "cannot run"], ["false", "not running"]]) {
            await a.eval(`app.plugins.plugins.teamtypev.settings.command=${JSON.stringify(command)}`)
            await w.until(status, async () => (await a.status()).includes(status))
            await a.open(NOTE)
            await a.cursorTo(0)
            await a.type(status)
            await w.until("saved", () => w.read("a", NOTE).startsWith(status))
            await a.eval(`app.vault.modify(app.vault.getAbstractFileByPath("关.md"), ${JSON.stringify(status)}).then(()=>1)`)
            assert.equal(w.read("a", "关.md"), status)
        }
    },

    /** Obsidian's settings, plugins included, must not reach others. */
    async settings(w) {
        w.write("a", NOTE, START)
        w.write("a", ".gitignore", "*.tmp.md")
        w.write("a", "草稿.tmp.md", "草稿\n")
        const a = await w.obsidian("a")
        await w.until("message", async () => (await a.allNotices()).includes("Obsidian settings"))
        await a.eval("app.commands.executeCommandById('teamtypev:keep-private')")
        await w.until("ignored", () => w.read("a", ".gitignore") === "*.tmp.md\n.obsidian/\n.trash/\n")
        await w.share()
        await w.until("joined", () => w.exists("b", NOTE))
        await a.connected()
        // An ignored note is an ordinary one.
        await a.open("草稿.tmp.md")
        await a.cursorTo(0)
        await a.type("我的")
        await w.until("saved", () => w.read("a", "草稿.tmp.md") === "我的草稿\n")
        assert.equal(await a.isShared("草稿.tmp.md"), false)
        assert.ok(!(await a.allNotices()).includes("cannot share"))
        await w.sleep(1000)
        assert.deepEqual([w.exists("b", ".obsidian"), w.exists("b", "草稿.tmp.md")], [false, false])
    },
    /** Random actions for 25 s; everything either person added must be there exactly once. `SEED` repeats a run. */
    async chaos(w) {
        const seed = Number(process.env.SEED || Date.now() % 100000)
        let state = seed + 1
        const random = (n) => (state = (state * 48271) % 2147483647) % n
        const files = ["一.md", "二.md"]
        const board = {nodes: files.map((file, i) => ({id: `${i}`, type: "file", file, x: i * 600, y: 0, width: 500, height: 500})), edges: []}
        const {a} = await begin(w, {...Object.fromEntries(files.map((f) => [f, "头\n中\n尾\n"])), "板.canvas": JSON.stringify(board)})
        await a.open("板.canvas")
        const nodes = "[...app.workspace.getLeavesOfType('canvas')[0].view.canvas.nodes.values()]"
        await w.until("cards", () => a.eval(`${nodes}.every(n=>n.child?.file)`))
        await a.eval("app.workspace.activeLeaf.setPinned(true)")
        await a.open(files[0], "'split'")
        const added = {[files[0]]: [], [files[1]]: []}
        const log = []
        let n = 0
        const token = (file, who) => {
            const text = `${who}${n++}；`
            added[file].push(text)
            return text
        }
        // Not `activeEditor`, which can be a card of the canvas.
        const active = () => a.eval("app.workspace.activeLeaf.view.file?.path")
        const mode = () => a.eval("app.workspace.activeLeaf.view.getMode?.()")
        const setMode = (m) => a.eval(`(()=>{const l=app.workspace.activeLeaf;const s=l.getViewState();s.state.mode='${m}';return l.setViewState(s).then(()=>1)})()`)
        const actions = {
            async type() {
                const file = await a.eval(`(()=>{const v=app.workspace.activeLeaf.view;if(v.getMode?.()!=="source")return null;const e=v.editor;e.focus();const l=${random(1000)}%e.lineCount();e.setCursor(l,e.getLine(l).length);return v.file.path})()`)
                if (!file) return
                for (let i = 0; i <= random(4); i++) await a.type(token(file, "甲"))
            },
            async other() {
                const file = files[random(2)]
                const text = token(file, "乙")
                const at = random(1000)
                await w.change(file, (t) => {
                    const lines = t.split("\n")
                    lines[at % lines.length] += text
                    return lines.join("\n")
                })
            },
            async program() {
                const file = files[random(2)]
                await a.eval(`app.vault.process(app.vault.getAbstractFileByPath("${file}"), (t) => t + ${JSON.stringify(token(file, "程"))}).then(()=>1)`)
            },
            async card() {
                const i = random(2)
                const card = `${nodes}[${i}].child?.editMode?.editor`
                const text = `卡${n}；`
                // One step, as a card can stop being edited at any moment. Until it has loaded its note, typing in it would replace the note.
                const done = await a.eval(`(()=>{const c=${nodes}[${i}];if(c.child?.lastSavedData==null)return "loading";const e=${card};if(!e){c.startEditing();return "started"}
                    const l=${random(1000)}%e.lineCount();e.replaceRange(${JSON.stringify(text)},{line:l,ch:e.getLine(l).length});return "typed"})()`)
                if (done === "typed") token(files[i], "卡")
                // Obsidian moves the focus to the card later, also away from a tab that is typed in by then; not if another tab hides it.
                if (done === "started") await w.until("focus in the card", () => a.eval(`!${nodes}[${i}].nodeEl.checkVisibility()||!!${card}?.hasFocus()`))
            },
            open: () => a.open(files[random(2)], ["false", "false", "'tab'", "'split'"][random(4)]),
            close: () => a.eval("(()=>{const l=app.workspace.getLeavesOfType('markdown');if(l.length>1&&l.includes(app.workspace.activeLeaf))app.workspace.activeLeaf.detach()})()"),
            read: async () => setMode((await mode()) === "source" ? "preview" : "source"),
            wait: () => w.sleep(random(2500)),
            async disconnect() {
                // An edit that was not answered yet may appear twice, see docs/design.md. An answer can take long on a slow computer.
                const start = Date.now()
                await w.until("answers", () => a.eval("(()=>{const r=app.plugins.plugins.teamtypev.session.rpc;if(r?.pending.size)return false;r?.proc.kill();return true})()"))
                console.log(`note: SEED=${seed}, answers before a disconnect after ${Date.now() - start} ms`)
            },
        }
        const often = ["type", "type", "type", "type", "other", "other", "other", "program", "card", "card", "card", "open", "open", "close", "read", "read", "wait"]
        for (const end = Date.now() + 25000; Date.now() < end;) {
            const name = random(60) ? often[random(often.length)] : "disconnect"
            log.push(`${name} ${await active()} ${await mode()} ${n}`)
            await actions[name]()
        }
        await a.connected()
        try {
            for (const file of files) {
                const all = (t) => added[file].every((x) => t.includes(x))
                const text = await w.same(`everything in ${file}`, file, all)
                for (const x of added[file]) assert.equal(count(text, x), 1, `${x} once in ${file}`)
            }
            await w.sleep(2500)
            for (const file of files) assert.ok(added[file].every((x) => count(w.read("b", file), x) === 1), `${file} stays`)
        } catch (e) {
            for (const file of files) for (const x of added[file]) if (count(w.read("b", file), x) !== 1) e.message += `\n${x} is ${count(w.read("b", file), x)} times in ${file}`
            throw new Error(`SEED=${seed}: ${e.message}\n${log.slice(-400).join(", ")}`)
        }
    },
    /** A tab is closed after the connection broke: before there is a new one, and while the plugin waits to hear which edits the daemon has. */
    async closing(w) {
        const {a} = await begin(w, {[NOTE]: START})
        const session = "app.plugins.plugins.teamtypev.session"
        await a.open(NOTE)
        await a.shared(NOTE)
        await a.eval(`(()=>{const S=Object.getPrototypeOf(${session});const {tryConnect}=S;S.tryConnect=async function(){while(window.__hold)await new Promise((r)=>setTimeout(r,50));return tryConnect.call(this)};
            const R=Object.getPrototypeOf(${session}.rpc);const {request}=R;
            R.request=function(m,p){return m==="applied"?new Promise((r)=>setTimeout(r,5000)).then(()=>request.call(this,m,p)):request.call(this,m,p)}})()`)
        let text = START
        for (const [i, isConnected] of [false, true].entries()) {
            await a.open(NOTE)
            await a.shared(NOTE)
            await a.cursorTo(0)
            await a.type(`开始${i}`)
            text = `开始${i}${text}`
            await w.same("typed", NOTE, (t) => t === text)
            // Between the last edit that the daemon has and the next one: it must not go back as typed here.
            await w.change(NOTE, (t) => `${t}间${i}\n`)
            text += `间${i}\n`
            await w.until("shown", async () => (await a.text()) === text)
            const pid = await a.eval(`window.__hold=${!isConnected},${session}.rpc.proc.pid`)
            process.kill(pid, "SIGSTOP")
            await a.type("未答")
            await w.sleep(200)
            process.kill(pid, "SIGKILL")
            await a.type("断线")
            if (isConnected) await w.until("connected anew", () => a.eval(`!!${session}.rpc&&${session}.rpc.proc.pid!==${pid}`))
            // Now the file on disk is not what the tab was made from.
            await w.change(NOTE, (t) => `${t}乙${i}\n`)
            await w.until("on disk", () => w.read("a", NOTE).endsWith(`乙${i}\n`))
            // Obsidian saves 2 s after typing; that save waits too.
            await w.sleep(2000)
            await a.eval("app.workspace.activeLeaf.detach()")
            await w.sleep(500)
            await a.eval("window.__hold=false")
            text = `开始${i}未答断线${text.slice(`开始${i}`.length)}乙${i}\n`
            await w.same(`everything typed, ${isConnected ? "connected" : "not connected"}`, NOTE, (t) => t === text)
            await w.sleep(2500)
            assert.equal(w.read("b", NOTE), text)
        }
        await a.open(NOTE)
        await a.shared(NOTE)
        assert.equal(await a.text(), text)
    },
    /** A daemon that stops writes the file twice: first without the last word it got, then with it. */
    async stopping(w) {
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withoutSave())
        await a.open(NOTE)
        await a.shared(NOTE)
        await a.cursorTo(0)
        // The daemon may have had any of these as it ended.
        const pid = await a.eval("app.plugins.plugins.teamtypev.session.rpc.proc.pid")
        process.kill(pid, "SIGSTOP")
        for (const word of ["甲一；", "甲二；", "甲三；"]) await a.type(word)
        w.stop(daemons.a, "SIGKILL")
        process.kill(pid, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        w.write("a", NOTE, `甲一；${START}乙一；\n`)
        await w.until("first shown", async () => (await a.text()).includes("乙一；"))
        w.write("a", NOTE, `甲一；甲二；${START}乙一；乙二；\n`)
        await w.until("second shown", async () => (await a.text()).includes("乙二；"))
        assert.equal(await a.text(), `甲一；甲二；甲三；${START}乙一；乙二；\n`)
    },
    /** Without a connection, Obsidian saves; just as it does, a daemon puts another file in place, with or without others' text. */
    async overwritten(w) {
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withoutSave())
        await a.open(NOTE)
        await a.shared(NOTE)
        w.stop(daemons.a, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        let [own, others] = ["", ""]
        for (const other of ["", "丙一；", "丙二；"]) {
            others += other
            // As a daemon does: a new file under the old name, here between reading and writing.
            await a.eval(`(()=>{const h=app.plugins.plugins.teamtypev.session.host;const f=h.changeDisk.bind(h);window.__n=0;window.__f=f;h.changeDisk=(p,change)=>f(p,(old)=>{const text=change(old);if(!window.__n++){const fs=require("fs");fs.writeFileSync(p+".new",${JSON.stringify(`${own}${START}${others}\n`)});fs.renameSync(p+".new",p)}return text})})()`)
            await a.cursorTo(0)
            own = `甲${own.length}；${own}`
            await a.type(own.slice(0, own.indexOf("；") + 1))
            await w.until("saved", () => a.eval("window.__n>1"))
            await a.eval("app.plugins.plugins.teamtypev.session.host.changeDisk=window.__f;1")
            assert.equal(await a.text(), `${own}${START}${others}\n`)
            assert.equal(w.read("a", NOTE), `${own}${START}${others}\n`)
        }
        daemons.a = w.daemon("a")
        await w.same("all there once", NOTE, (t) => t === `${own}${START}${others}\n`)
    },
    /** Without a connection, the text of a file must not be used once a newer one is saved, however late Obsidian's file system gives it. */
    async slowReads(w) {
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withoutSave())
        await a.open(NOTE)
        await a.shared(NOTE)
        w.stop(daemons.a, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        await a.eval("(()=>{const f=app.vault.adapter.fsPromises;const r=f.readFile;app.vault.adapter.fsPromises=Object.create(f,{readFile:{value:async(...x)=>{const t=await r.apply(f,x);await new Promise((d)=>setTimeout(d,1500));return t}}})})()")
        await a.cursorTo(0)
        await a.type("甲一；")
        await a.eval(`(()=>{const s=app.plugins.plugins.teamtypev.session;const [doc]=s.docs.values();s.noDaemonAt=Date.now();window.__reading=s.onDisk(doc.path);return s.save(doc)})()`)
        assert.equal(w.read("a", NOTE), `甲一；${START}`)
        await a.eval("window.__reading")
        assert.equal(await a.text(), `甲一；${START}`)
    },
    /** The daemon's last file is only merged after much more was typed. */
    async late(w) {
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withoutSave())
        const session = "app.plugins.plugins.teamtypev.session"
        await a.open(NOTE)
        await a.shared(NOTE)
        await a.cursorTo(0)
        const long = "长".repeat(400)
        const pid = await a.eval(`${session}.rpc.proc.pid`)
        process.kill(pid, "SIGSTOP")
        await a.type(long)
        w.stop(daemons.a, "SIGKILL")
        process.kill(pid, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        // More texts than the plugin remembers.
        await a.eval(`(()=>{const e=app.workspace.activeEditor.editor;for(let i=0;i<205;i++)e.replaceRange("短",e.offsetToPos(400+i))})()`)
        w.write("a", NOTE, `${long}${START}乙一；\n`)
        await w.until("shown", async () => (await a.text()).includes("乙一；"))
        assert.equal(await a.text(), `${long}${"短".repeat(205)}${START}乙一；\n`)
    },
    /**
     * teamtypev is killed or hangs, and Obsidian quits at once, while teamtypev has an edit whose answer never came.
     * Each word must be there once afterwards: without `teamtypev save`, nobody could tell that the file has that edit.
     */
    async quitting(w) {
        if (!hasSave) return console.log("note: skipped, this teamtypev has no `save`")
        // Longer than a pipe holds, so that a save cut off by the end of Obsidian would be noticed.
        const long = "长长的一行。\n".repeat(16000)
        let text = `${START}${long}`
        const {daemons} = await begin(w, {[NOTE]: text}, [])
        for (const how of ["killed", "hung", "hung, tab closed"]) {
            const a = await w.obsidian("a")
            await a.connected()
            await a.open(NOTE)
            await a.shared(NOTE)
            await a.cursorTo(0)
            await a.type("开；")
            text = `开；${text}`
            await w.same("typed", NOTE, (t) => t === text)
            await w.until("answered", () => a.eval("!app.plugins.plugins.teamtypev.session.rpc.pending.size"))
            await a.eval('window.__unheard="";app.plugins.plugins.teamtypev.session.rpc.proc.stdout.removeAllListeners("data").on("data",(d)=>(window.__unheard+=d))&&1')
            // The daemon ends before it could write the file: only its store tells that it has the edit.
            fs.chmodSync(w.dir.a, 0o555)
            await a.type("未答；")
            await w.until("the daemon has it", () => w.read("b", NOTE).startsWith("开；未答；"))
            await w.change(NOTE, (t) => t.replace("未答；", "未乙；答；"))
            await w.until("the daemon has both", () => a.eval('window.__unheard.includes("乙；")'))
            const old = daemons.a
            w.stop(old, how.startsWith("hung") ? "SIGSTOP" : "SIGKILL")
            fs.chmodSync(w.dir.a, 0o755)
            await a.type("其后；")
            await w.change(NOTE, (t) => `${t}乙；\n`)
            if (how.endsWith("tab closed")) await a.eval("app.workspace.activeLeaf.detach()")
            const quit = a.quit()
            if (how.startsWith("hung")) {
                await w.sleep(1500)
                w.stop(old, "SIGKILL")
            }
            await quit
            text = `开；未乙；答；其后；${text.slice(2)}`
            assert.equal(w.read("a", NOTE), text, `${how}: saved as Obsidian ended`)
            daemons.a = w.daemon("a")
            text += "乙；\n"
            await w.same(`${how}: each word once`, NOTE, (t) => t === text, 60000)
            await w.sleep(1500)
            assert.equal(w.read("a", NOTE), text)
        }
    },
    /** A daemon starts while `teamtypev save` has saved but not ended: only one of them may be given the unanswered edits. */
    async returning(w) {
        if (!hasSave) return console.log("note: skipped, this teamtypev has no `save`")
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withSave(`"$teamtypev" "$@"; code=$?; touch '${w.work}/saved'; sleep 8; exit $code`))
        const session = "app.plugins.plugins.teamtypev.session"
        await a.open(NOTE)
        await a.shared(NOTE)
        await a.cursorTo(0)
        await a.eval(`${session}.rpc.proc.stdout.removeAllListeners("data").resume()&&1`)
        await a.type("未答；")
        await w.until("the daemon has it", () => w.read("b", NOTE).startsWith("未答；"))
        w.stop(daemons.a, "SIGKILL")
        await a.type("其后；")
        await w.until("saved", () => fs.existsSync(path.join(w.work, "saved")))
        daemons.a = w.daemon("a")
        await w.until("connected anew", () => a.eval(`!!${session}.rpc`))
        assert.ok(await a.eval(`!![...${session}.docs.values()][0].saving`), "still saving")
        await a.type("又后；")
        await w.change(NOTE, (t) => `${t}乙；\n`)
        const text = `未答；其后；又后；${START}乙；\n`
        await w.same("each word once", NOTE, (t) => t === text)
        await w.until("editor too", async () => (await a.text()) === text)
    },
    /** After failures, a later run succeeds, though nobody types. */
    async failedSaves(w) {
        await failing(w, async ({a, daemons, save, good, hasOwn}) => {
            daemons.a = null
            save(good)
            await retryNow(w, a)
            await w.until("saved", hasOwn)
            await w.until("editor too", async () => (await a.text()).endsWith("丙；\n"))
        })
    },
    /** After failures, a daemon starts. */
    async failedSavesDaemon(w) {
        await failing(w, async ({daemons}) => {
            daemons.a = w.daemon("a")
        })
    },
    /** After failures, the tab closes and a daemon starts, which first refuses the note, as it does while Git runs. */
    async failedSavesRefused(w) {
        await failing(w, async ({a, daemons}) => {
            await a.eval(`(()=>{const s=app.plugins.plugins.teamtypev.session;const {open}=s;s.open=(doc,rpc)=>{delete s.open;const {request}=rpc;
                rpc.request=(method,params)=>{if(method!=="open")return request.call(rpc,method,params);delete rpc.request;return request.call(rpc,method,{...params,uri:"file:///elsewhere.md"})};
                return open.call(s,doc,rpc)};app.workspace.activeLeaf.detach()})()`)
            daemons.a = w.daemon("a")
            await w.until("refused", () => a.eval("!!app.plugins.plugins.teamtypev.session.refused.size"))
            await retryNow(w, a)
        })
    },
    /** After failures, the tab closes and the note is deleted outside Obsidian: its text goes into a file of its own, not into a new note of that name. */
    async failedSavesGone(w) {
        if (!hasSave) return console.log("note: skipped, this teamtypev has no `save`")
        const {a, daemons} = await begin(w, {[NOTE]: START}, ["a"], w.withSave("kill -9 $$"))
        const session = "app.plugins.plugins.teamtypev.session"
        await a.open(NOTE)
        await a.shared(NOTE)
        w.stop(daemons.a, "SIGKILL")
        await w.until("noticed", async () => !(await a.status()).includes("connected"))
        await a.cursorTo(0)
        await a.type("未存；")
        await w.until("failed", () => a.eval(`[...${session}.docs.values()].some((d)=>!d.saving&&d.unanswered.length)`))
        await a.eval("app.workspace.activeLeaf.detach()")
        await w.until("told", async () => (await a.allNotices()).includes("has not saved"))
        fs.rmSync(path.join(w.dir.a, NOTE))
        await retryNow(w, a)
        await w.until("given up", () => a.eval(`!${session}.docs.size`))
        const kept = path.join(w.dir.a, ".teamtypev/obsidian")
        assert.deepEqual(fs.readdirSync(kept).map((name) => fs.readFileSync(path.join(kept, name), "utf8")), [`未存；${START}`])
        assert.ok(!w.exists("a", NOTE))
    },
    /** Obsidian quits while saving fails; the next one saves the note, without a daemon and without opening it. */
    async failedSavesQuit(w) {
        await failing(w, async ({a, daemons, save, good, command, hasOwn}) => {
            daemons.a = null
            await a.quit()
            save(good)
            const kept = path.join(w.dir.a, ".teamtypev/obsidian")
            const others = [path.join(kept, "damaged.json"), path.join(kept, "gone.json")]
            fs.writeFileSync(others[0], "{")
            fs.writeFileSync(others[1], JSON.stringify({note: "没了.md", base: "", text: "没了的字", sent: [], runningSince: null}))
            await w.obsidian("a", command)
            await w.until("saved", hasOwn)
            const aside = path.join(kept, fs.readdirSync(kept).find((name) => name.startsWith("没了 ")))
            assert.equal(fs.readFileSync(aside, "utf8"), "没了的字")
            assert.ok(!w.exists("a", "没了.md"))
            for (const file of [...others, aside]) fs.rmSync(file)
        })
    },
    /** As `failedSavesQuit`, but a daemon starts before Obsidian, and the note is open. */
    async failedSavesQuitDaemon(w) {
        await failing(w, async ({a, daemons, command}) => {
            await a.quit()
            daemons.a = w.daemon("a")
            const again = await w.obsidian("a", command)
            await again.open(NOTE)
            await again.connected()
        })
    },
    /** Obsidian is killed during a save, which goes on for a moment; the next Obsidian saves the note. */
    async failedSavesKilled(w) {
        await failing(w, async ({a, daemons, save, good, command, hasOwn}) => {
            daemons.a = null
            const started = path.join(w.work, "started")
            save(`touch '${started}'; sleep 3; ${good}`)
            await a.cursorTo(0)
            await a.type("误")
            await a.undo()
            await w.until("a save runs", () => fs.existsSync(started))
            w.stop(a.proc, "SIGKILL")
            save(good)
            await w.obsidian("a", command)
            await w.until("saved", hasOwn, 60000)
        })
    },
    /**
     * Kills teamtypev or its client again and again for 45 s while both type; no word may be lost.
     * None may be there twice either, unless the daemon died or cannot tell which edits it has: see docs/design.md.
     * Half of the clients are frozen first, so that the daemon applies edits whose answers do not arrive.
     * SIGHUP is what teamtypev gets when its window is closed, SIGINT on Control+C.
     * With `KEEP_GOING`, faults are only counted. `KILL`, e.g. `daemon 4000,SIGHUP 0`, picks what is killed and for how many ms it stays down; `KILL_MS` sets the 45 s. With `ALONE`, the other person does not type. `DISK_LATE` delays the news of changed files by so many ms, as a Mac can.
     */
    async kill(w) {
        const random = (n) => Math.floor(Math.random() * n)
        const {a, daemons} = await begin(w, {[NOTE]: "头\n中\n尾\n"})
        await a.open(NOTE)
        await a.shared(NOTE)
        const session = "app.plugins.plugins.teamtypev.session"
        if (process.env.DISK_LATE) await a.eval(`(s=>{const f=s.onDisk;s.onDisk=async function(p){await new Promise((r)=>setTimeout(r,${Number(process.env.DISK_LATE)}));return f.call(this,p)}})(${session})`)
        await a.eval(record(session))
        const signal = (pid, name) => process.kill(pid, name)
        let words = []
        let n = 0
        const word = (who) => {
            words.push(`${who}${n++}；`)
            return words.at(-1)
        }
        const kinds = [["daemon", 0], ["daemon", 4000], ["daemon", 10000], ["SIGHUP", 0], ["SIGHUP", 4000], ["SIGHUP", 10000], ["SIGINT", 0], ["SIGINT", 4000], ["SIGINT", 10000], ["client", 0], ["frozen client", 0]].filter(([how, ms]) => !process.env.KILL || process.env.KILL.split(",").includes(`${how} ${ms}`))
        const [faults, known] = [[], []]
        const totals = {}
        let [n_unanswered, n_rounds] = [0, 0]
        const countUnanswered = () => a.eval(`(d=>(d.unanswered??d.live?.unanswered)?.length??-1)([...${session}.docs.values()][0])`)
        for (const end = Date.now() + Number(process.env.KILL_MS ?? 45000); Date.now() < end;) {
            // One kind always leaves edits without an answer, so it comes first.
            const [how, downMs] = (!n_rounds++ && kinds.find(([how]) => how === "frozen client")) || kinds[random(kinds.length)]
            words = []
            await a.eval('window.__record=[];1')
            // Not while typing: a slow page would answer late, and the longer typing would slow it more.
            const client = await a.eval(`${session}.rpc.proc.pid`)
            await a.eval(`(()=>{const e=app.workspace.activeEditor.editor;e.focus();const l=${random(3)};e.setCursor(l,e.getLine(l).length)})()`)
            let [typing, unanswered] = [true, undefined]
            const own = (async () => {
                for (; typing; await w.sleep(random(8))) await a.type(word("甲"))
            })()
            const others = (async () => {
                for (; typing && !process.env.ALONE; await w.sleep(random(60))) {
                    const line = random(3)
                    await w.change(NOTE, (t) => t.split("\n").map((x, i) => (i === line ? x + word("乙") : x)).join("\n"))
                }
            })()
            await w.sleep(300 + random(700))
            if (!how.endsWith("client")) {
                const {a: old} = daemons
                old.kill(how === "daemon" ? "SIGKILL" : how)
                await w.until("daemon ended", () => old.exitCode !== null || old.signalCode !== null)
                await w.sleep(downMs)
                daemons.a = w.daemon("a")
            } else {
                if (how === "frozen client") {
                    signal(client, "SIGSTOP")
                    await w.sleep(random(30))
                    unanswered = await w.until("an edit without an answer", countUnanswered)
                }
                signal(client, "SIGKILL")
            }
            unanswered ??= await countUnanswered()
            await w.sleep(300)
            typing = false
            await Promise.all([own, others])
            await w.until("connected anew", () => a.eval(`!!${session}.rpc&&${session}.rpc.proc.pid!==${client}&&!${session}.rpc.pending.size`), 60000)
            // Equal and at rest: a lost word never comes, so do not wait for all.
            let last
            const text = await w.until("both sides equal", async () => {
                const now = await a.text()
                const rests = now === last && now === w.read("a", NOTE) && now === w.read("b", NOTE)
                last = now
                await w.sleep(700)
                return rests && [now]
            }, 60000).then(([t]) => t)
            const [lost, twice] = [words.filter((x) => count(text, x) === 0), words.filter((x) => count(text, x) > 1)]
            const kind = `${how}${downMs ? `, down ${downMs / 1000} s` : ""}`
            const total = (totals[kind] ??= {kills: 0, twice: 0, lost: 0})
            total.kills++
            total.twice += twice.length > 0
            total.lost += lost.length > 0
            const mayRepeat = how === "daemon" || !(await a.eval(`!!${session}.rpc?.namesEdits`))
            n_unanswered += Math.max(0, unanswered)
            // What happened, to find the cause.
            if (lost.length || twice.length) fs.writeFileSync(path.join(w.work, `fault-${faults.length + known.length}.json`), JSON.stringify({how, downMs, lost, twice, words, text, record: await a.eval("window.__record")}))
            if (lost.length || twice.length) (lost.length || !mayRepeat ? faults : known).push(`${kind}: lost ${lost}, twice ${twice}, of ${words.length}; unanswered ${unanswered}${lost.length ? `, in ${JSON.stringify(text)}` : ""}`)
            // Short texts again, or each round would be slower than the last.
            await a.eval("app.workspace.activeEditor.editor.setValue('头\\n中\\n尾\\n')")
            await w.same("emptied", NOTE, (t) => t === "头\n中\n尾\n")
        }
        console.log(`note: ${JSON.stringify(totals)}`)
        for (const f of [...faults, ...known]) console.log(`note: ${f}`)
        if (!process.env.KEEP_GOING) assert.deepEqual(faults, [])
        if (kinds.some(([how]) => how === "frozen client")) assert.ok(n_unanswered > 0, "some kills left edits without an answer")
    },
}
