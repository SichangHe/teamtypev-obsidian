// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {Transaction} from "@codemirror/state"
import {EditorView, ViewPlugin} from "@codemirror/view"
import {App, FileSystemAdapter, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf} from "obsidian"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import {hookAdapter, Saving, VaultAdapter} from "./adapter"
import {remoteCursors} from "./cursors"
import {changeFile} from "./file"
import {Session} from "./session"

const MARKER = ".teamtypev"
const EXTRA_BIN_DIRS = [".local/bin", ".cargo/bin"].map((d) => path.join(os.homedir(), d)).concat(["/opt/homebrew/bin", "/usr/local/bin"])
const NOTICE_MS = 10000

/** What Obsidian does not document of `MarkdownView`. */
interface NoteView {
    /** The text it last read or wrote on disk, or null while it loads a file. */
    lastSavedData: string | null
    /** Sets `data` to the text of the mode it is in, and tells other editors of the file. */
    onInternalDataChange(): void
    /** Set while it writes `lastSavedData`, which is not on disk yet. */
    savePromise: Promise<void> | null
    loadFileInternal(file: TFile, clear: boolean): Promise<void>
    /** Shows `data`, which without `clear` comes from another editor of the file in Obsidian, or from disk. */
    setData(data: string, clear: boolean): void
    /** Saves the tab: calls `adapter.write` before it first waits. */
    writeData(file: TFile, data: string, previous: string): Promise<void>
}

/** A note in a canvas card or embedded in another note, which Obsidian does not document. */
interface Card {
    file: TFile | null
    /** The part of the note it shows, or "". */
    subpath: string
    /** The text of that part. */
    text: string
    /** The whole note, as Obsidian saves it. */
    data: string
    /** Tells tabs of the file its text, and maybe writes it. */
    save(text: string, now?: boolean): Promise<void>
    lastSavedData: string | null
    /** Shows the note as changed elsewhere, on disk or in a tab, even if that takes back what was just typed. */
    loadContents(data: string, cache?: unknown): void
    writeData(file: TFile, data: string, previous: string): Promise<void>
}

/** Null if this version of Obsidian has none like it. */
function cardPrototype(app: App): Card | null {
    const create = (app as any).embedRegistry?.embedByExtension?.md
    const card = create?.({app, containerEl: createDiv(), state: {}}, null, "")
    const proto = card && Object.getPrototypeOf(card)
    return proto && [proto.loadContents, proto.save, proto.writeData].every((f) => typeof f === "function") ? proto : null
}

/** Replaces methods of `proto`. Returns the function that undoes it. */
function override<T extends object>(proto: T, methods: Partial<T> & ThisType<any>): () => void {
    const names = Object.keys(methods) as (keyof T)[]
    const own = names.map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const)
    Object.assign(proto, methods)
    return () => {
        for (const [name, was] of own) {
            if (was) Object.defineProperty(proto, name, was)
            else delete proto[name]
        }
    }
}

/** What others need not get, by default inside the vault: settings with plugins, and deleted notes. */
const TRASH = ".trash"

function findSharedDir(dir: string): string | null {
    if (fs.existsSync(path.join(dir, MARKER))) return dir
    const parent = path.dirname(dir)
    return parent === dir ? null : findSharedDir(parent)
}

/** Obsidian is started from the Dock, so its `PATH` lacks the usual install locations. */
function resolveCommand(command: string): string {
    if (command.includes(path.sep)) return command
    const dir = EXTRA_BIN_DIRS.find((d) => fs.existsSync(path.join(d, command)))
    return dir ? path.join(dir, command) : command
}

const editorOf = (view: MarkdownView) => (view.editor as unknown as {cm?: EditorView}).cm

export default class TeamTypeVPlugin extends Plugin {
    settings = {command: "teamtypev"}
    private session: Session | null = null
    private root = ""
    /** Also those whose tab was just closed: Obsidian saves them after that. */
    private tabs = new WeakMap<EditorView, MarkdownView>()
    /** While a tab tells the other editors of its file about its text. */
    private fromTab = false
    /** While a card tells tabs its text. */
    private fromCard = false
    /** The text last shown in or taken from each card, and whether it was typed in since. */
    private cards = new WeakMap<Card, {known: string; typed: boolean}>()
    /** While a tab or card calls `adapter.write` to save. */
    private saving: Saving | undefined

    async onload() {
        this.settings = {...this.settings, ...(await this.loadData())}
        this.addSettingTab(new Settings(this))
        if (!(this.app.vault.adapter instanceof FileSystemAdapter)) return
        const adapter = this.app.vault.adapter as VaultAdapter
        const note = MarkdownView.prototype as unknown as NoteView
        const card = cardPrototype(this.app)
        if (!card || ![note.loadFileInternal, note.onInternalDataChange, note.setData, note.writeData, adapter.reconcileInternalFile].every((f) => typeof f === "function")) {
            new Notice("TeamTypeV does not work with this version of Obsidian, so it is off. Look for a newer TeamTypeV plugin.", 0)
            return
        }
        // The daemon names files under the resolved directory.
        const root = (this.root = fs.realpathSync(adapter.getBasePath()))
        const status = this.addStatusBarItem()
        const session = new Session({
            command: () => resolveCommand(this.settings.command),
            directory: () => findSharedDir(root),
            changeDisk: changeFile,
            syncTabs: () => this.syncTabs(session, root),
            shown: (cm, brought) => this.refreshTab(cm, brought),
            released: (cm, abs, saved) => this.releaseTab(cm, abs, saved),
            notice: (m) => new Notice(m, NOTICE_MS),
            status: (m) => status.setText(`TeamTypeV: ${m}`),
        })
        this.session = session
        session.restore(root)
        this.register(hookAdapter(adapter, session, (p) => path.join(root, p), () => this.saving, (this.app as any).internalPlugins?.getPluginById?.("file-recovery")?.instance))
        const sync = () => this.syncTabs(session, root)
        this.register(this.hookTabs(session, sync))
        this.register(this.hookCards(card, session))
        this.registerEditorExtension([
            remoteCursors,
            EditorView.updateListener.of((u) => session.onUpdate(u)),
            // Obsidian gives a tab a new editor state for each file, which replaces this plugin's instance.
            ViewPlugin.define((view) => {
                window.setTimeout(sync)
                return {destroy: () => session.detach(view)}
            }),
        ])
        this.registerEvent(this.app.workspace.on("layout-change", sync))
        this.registerEvent(this.app.workspace.on("file-open", sync))
        this.addCommand({id: "keep-private", name: "Keep my settings and deleted notes private", callback: () => this.keepPrivate()})
        this.app.workspace.onLayoutReady(async () => {
            if (findSharedDir(root) && (await this.notIgnored()).length) {
                new Notice(`TeamTypeV: others get your Obsidian settings, plugins and deleted notes too. To stop that, run the command "TeamTypeV: Keep my settings and deleted notes private".`, 0)
            }
            // Obsidian waits for its open tabs only: the save of one closed just before would be cut off.
            this.registerEvent(this.app.workspace.on("quit", (tasks) => tasks.addPromise(session.saved())))
            void session.run()
        })
    }

    onunload() {
        this.session?.stop()
    }

    private noteTabs(): MarkdownView[] {
        const views: MarkdownView[] = []
        this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
            if (leaf.view instanceof MarkdownView) views.push(leaf.view)
        })
        return views
    }

    /** Shares each Markdown file shown in a tab, and stops sharing files no longer shown. */
    private syncTabs(session: Session, root: string) {
        const shown = new Map<EditorView, {view: MarkdownView; abs: string}>()
        for (const view of this.noteTabs()) {
            const cm = editorOf(view)
            if (cm) this.tabs.set(cm, view)
            if (cm && view.file?.extension === "md") shown.set(cm, {view, abs: path.join(root, view.file.path)})
        }
        for (const cm of session.views()) {
            if (shown.get(cm)?.abs !== session.pathOf(cm)) session.detach(cm)
        }
        for (const [cm, {view, abs}] of shown) {
            session.attach(cm, abs, () => {
                const current = view.file && path.join(root, view.file.path) === abs && editorOf(view) === cm
                const {lastSavedData, savePromise} = view as unknown as NoteView
                if (!current || savePromise) return null
                // In reading view, Obsidian leaves older text in the hidden editor.
                const text = view.getViewData()
                if (cm.state.doc.toString() !== text) cm.dispatch({changes: {from: 0, to: cm.state.doc.length, insert: text}, annotations: Transaction.addToHistory.of(false)})
                return lastSavedData
            })
        }
    }

    /**
     * On a switch between editing and reading view, Obsidian puts `data` into the other mode, and it
     * updates `data` only 10 ms after the editor. Older text would then be sent as if typed.
     */
    private refreshTab(cm: EditorView, brought: boolean) {
        const view = this.tabs.get(cm)
        // It may already load another file.
        if (!view?.file || path.join(this.root, view.file.path) !== this.session?.pathOf(cm)) return
        if (view.getMode() === "preview") view.previewMode.set(cm.state.doc.toString(), false)
        else if (!brought) return
        ;(view as unknown as NoteView).onInternalDataChange()
    }

    /** Obsidian then sees text that `saved` lacks as typed, and saves it. */
    private releaseTab(cm: EditorView, abs: string, saved: string) {
        const view = this.tabs.get(cm)
        const shows = view?.file && path.join(this.root, view.file.path) === abs
        if (!shows || (view as unknown as NoteView).lastSavedData === null) return
        ;(view as unknown as NoteView).lastSavedData = saved
        if (cm.state.doc.toString() !== saved) view.requestSave()
    }

    /**
     * Tabs of shared files get changes from the session; reloading them from disk could take back
     * newer text. Their saves are told apart from what programs write.
     */
    private hookTabs(session: Session, sync: () => void): () => void {
        const proto = MarkdownView.prototype as unknown as NoteView
        const plugin = this
        const {loadFileInternal, onInternalDataChange, setData, writeData} = proto
        return override(proto, {
            async loadFileInternal(file, clear) {
                const cm = editorOf(this)
                const path = cm && session.pathOf(cm)
                return clear || path === undefined ? loadFileInternal.call(this, file, clear) : session.onDisk(path)
            },
            setData(data, clear) {
                const cm = editorOf(this)
                const shared = cm && session.pathOf(cm)
                if (clear) return setData.call(this, data, clear)
                const abs = this.file && path.join(plugin.root, this.file.path)
                // The session merges what cards have. If the tab is about to be shared, it gets that soon.
                if (plugin.fromCard && (shared !== undefined || (abs && session.canShare(abs)))) return
                if (shared === undefined) setData.call(this, data, clear)
                // Else the tab still loads another file, which `data` is about.
                else if (!plugin.fromTab && abs === shared) session.onOtherEditor(shared, data)
            },
            onInternalDataChange() {
                // It is empty while it loads another file, whose cards would become empty too.
                if (this.lastSavedData === null && session.isActive()) return
                // Telling a card may bring up text that all tabs must be told about, within this call.
                const outer = plugin.fromTab
                plugin.fromTab = true
                try {
                    onInternalDataChange.call(this)
                } finally {
                    plugin.fromTab = outer
                }
            },
            writeData(file, data, previous) {
                if (!session.isActive()) return writeData.call(this, file, data, previous)
                // A tab is not shared during its save, so it may have to be after it.
                return plugin.whileSaving({base: previous, isTab: true}, () => writeData.call(this, file, data, previous)).finally(() => window.setTimeout(sync))
            },
        })
    }

    /**
     * Cards of shared files show the shared text, with all that was typed in them. What is typed in
     * a card is merged as made from the text it showed.
     */
    private hookCards(proto: Card, session: Session): () => void {
        const plugin = this
        const {loadContents, save, writeData} = proto
        const absOf = (card: Card) => card.file && path.join(plugin.root, card.file.path)
        const stateOf = (card: Card) => {
            const state = plugin.cards.get(card) ?? {known: card.lastSavedData ?? "", typed: false}
            plugin.cards.set(card, state)
            return state
        }
        /** Merges what was typed in the card since `known`. */
        const take = (card: Card) => {
            const abs = absOf(card)
            const state = stateOf(card)
            if (!state.typed || !abs || session.text(abs) === undefined) return
            const base = state.known
            Object.assign(state, {known: card.data, typed: false})
            session.merge(abs, base, card.data)
        }
        return override(proto, {
            loadContents(this: Card, data, cache) {
                if (!session.isActive()) return loadContents.call(this, data, cache)
                take(this)
                const abs = absOf(this)
                const shared = abs && !this.subpath ? session.text(abs) : undefined
                Object.assign(stateOf(this), {known: shared ?? data, typed: false})
                // Obsidian leaves the older text there, and a save that waits for another writes it.
                this.data = shared ?? data
                loadContents.call(this, shared ?? data, shared === undefined || shared === data ? cache : undefined)
            },
            save(this: Card, text, now) {
                if (!session.isActive()) return save.call(this, text, now)
                // Before it has loaded its file, a card is empty.
                if (this.lastSavedData !== null && text !== this.text) stateOf(this).typed = true
                plugin.fromCard = true
                try {
                    // It tells the tabs before it first waits.
                    return save.call(this, text, now)
                } finally {
                    plugin.fromCard = false
                    take(this)
                }
            },
            writeData(this: Card, file, data, previous) {
                if (!session.isActive()) return writeData.call(this, file, data, previous)
                const state = stateOf(this)
                const base = state.known
                Object.assign(state, {known: data, typed: false})
                return plugin.whileSaving({base, isTab: false}, () => writeData.call(this, file, data, previous))
            },
        })
    }

    private whileSaving<T>(saving: Saving, write: () => T): T {
        this.saving = saving
        try {
            return write()
        } finally {
            this.saving = undefined
        }
    }

    private async readIgnores(): Promise<string> {
        const {adapter} = this.app.vault
        return (await adapter.exists(".gitignore")) ? adapter.read(".gitignore") : ""
    }

    /** The private folders that `.gitignore` does not name. */
    private async notIgnored(): Promise<string[]> {
        const named = (await this.readIgnores()).split(/\r?\n/).map((l) => l.trim().replace(/^\/|\/$/g, ""))
        return [this.app.vault.configDir, TRASH].filter((dir) => !named.includes(dir))
    }

    // 🧑 ".obsidian in .gitignore, and the plugin ignores gitignored files"
    private async keepPrivate() {
        const missing = await this.notIgnored()
        if (missing.length) {
            const old = await this.readIgnores()
            await this.app.vault.adapter.write(".gitignore", `${old}${old && !old.endsWith("\n") ? "\n" : ""}${missing.map((dir) => `${dir}/\n`).join("")}`)
        }
        new Notice("TeamTypeV: your settings and deleted notes are listed in .gitignore, so they are not shared from now on.", NOTICE_MS)
    }
}

class Settings extends PluginSettingTab {
    constructor(private plugin: TeamTypeVPlugin) {
        super(plugin.app, plugin)
    }
    display() {
        this.containerEl.empty()
        new Setting(this.containerEl)
            .setName("teamtypev command")
            .setDesc("Where the teamtypev program is.")
            .addText((t) =>
                t.setValue(this.plugin.settings.command).onChange(async (v) => {
                    this.plugin.settings.command = v.trim() || "teamtypev"
                    await this.plugin.saveData(this.plugin.settings)
                }),
            )
    }
}
