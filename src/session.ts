// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {Annotation, ChangeSet, Text, Transaction} from "@codemirror/state"
import {EditorView, ViewUpdate} from "@codemirror/view"
import {existsSync, readFileSync} from "fs"
import {fileURLToPath, pathToFileURL} from "url"
import type {Saving} from "./adapter"
import {clearRemoteCursors, setRemoteCursor} from "./cursors"
import {Lost, Refused, Rpc, saveWithoutDaemon} from "./rpc"
import {deltas2specs, DELETION_BY_DAEMON, diffTexts, mergeInto, offset2pos, pos2offsetClamped, toEdits, toText, transactionChanges, wellFormed, Change, Delta, Range} from "./text"

/** Marks transactions this plugin makes to bring an editor to the shared text. */
const synced = Annotation.define<boolean>()

/** One `open` of a file on one connection. Answers and edits of an earlier one do not concern it. */
interface Live {
    rpc: Rpc
    /** Edits sent: the protocol's editor revision. */
    sent: number
    /** Edits received: the protocol's daemon revision. */
    received: number
    /** Names this `open`: the daemon knows an edit by it and the edit's number. */
    session: string
    /** Remote edits held back while an input method composes. */
    held: {revision: number; delta: Delta[]}[]
}

interface Doc {
    path: string
    uri: string
    /** Every editor showing the file. */
    views: Set<EditorView>
    /** The text of all `views`. */
    text: Text
    /** The last text the daemon surely had. Reopening from it merges what both sides did since. */
    base: Text
    /** The latest text on disk that the editor had too. The daemon may have written later texts since. */
    disk: Text
    /**
     * Without a connection: the texts that a daemon may have written before it ended, so none typed later, with what was merged from
     * the disk since. Compared with others, a word of ours can look new or deleted. Null: not known yet.
     * Made only when needed: with many texts that takes long, and what a daemon writes meanwhile must not be missed.
     */
    diskBases: (() => Text[]) | null
    /** Edits sent in the latest `open` and not answered, each with the text right after it. The daemon may have them, also after the connection ended. */
    unanswered: {session: string; n: number; text: Text}[]
    /** `base` before changes from the disk came into it, which `unanswered` do not have. */
    baseBeforeDisk: Text | null
    /** Latest texts: what Obsidian writes was made from one of them. */
    recent: Text[]
    /** How many of the last `recent` came after the last remote edit. */
    n_own: number
    /** Latest texts that programs wrote, who may go on from them. */
    written: Text[]
    /** Latest texts that programs or Obsidian read. A program may write long after, when `recent` has only later ones. */
    read: Text[]
    live: Live | null
    /** Until the daemon told which of `unanswered` it has; `live` is null meanwhile. */
    opening: Promise<void> | null
    /** While `teamtypev save` runs for it. It settles `unanswered`, so nothing else may meanwhile: `live` stays null. */
    saving: Promise<boolean> | null
    /** Edits refused in a row. */
    n_refused: number
}

export interface Host {
    command(): string
    /** The shared directory around the vault, or null. */
    directory(): string | null
    /** `changeFile` of `file.ts`. */
    changeDisk(path: string, change: (old: string | null) => string | null): boolean
    /** Calls `Session.attach` and `detach` to match the open tabs. */
    syncTabs(): void
    /** The text in `view` changed, `brought` to it from elsewhere or typed in it. */
    shown(view: EditorView, brought: boolean): void
    /** `view` is no longer shared. If it still shows `path`, its text on disk is `saved`. */
    released(view: EditorView, path: string, saved: string): void
    notice(msg: string): void
    status(msg: string): void
}

const RETRY_MS = 3000
/** Far more than change within the 2 s after which Obsidian saves. */
const N_RECENT_TEXTS = 200
/** Attempts to write a file that other programs write too. */
const N_DISK_WRITES = 10
const N_WRITTEN = 50
/** Obsidian reads a note after each save, so this is 10 min of typing. */
const N_READ = 300
const N_CLOSED = 500
const N_CLOSED_TEXTS = 40
/** Until then, a file that a tab stopped sharing keeps more, up to this size, for programs that read it before. */
const CLOSED_RECENTLY_MS = 600000
const MAX_CLOSED_CHARS = 20e6

/** Texts of a file that no tab shares, the latest last: up to `n_max` until the time `until`. */
interface Closed {
    texts: string[]
    written?: string
    n_max: number
    until: number
}

function trimmed(known: Closed): Closed {
    const n_max = Date.now() < known.until ? known.n_max : N_CLOSED_TEXTS
    return {...known, n_max, texts: known.texts.slice(-n_max)}
}
const MAX_REFUSED = 3
const COMPOSITION_POLL_MS = 50
const GIT_RUNNING = /^Git is running/
const IGNORED = /is ignored$/

/** The connection to the daemon and the files shared through it. */
export class Session {
    private rpc: Rpc | null = null
    private connecting: Promise<Lost | null> | null = null
    private docs = new Map<string, Doc>()
    private byView = new Map<EditorView, Doc>()
    /** Work on one path runs in turn: `open`, `close` and writes without a tab. */
    private queues = new Map<string, Promise<unknown>>()
    /** Files the daemon refused; Obsidian handles them on disk. */
    private refused = new Set<string>()
    /** Files or folders being renamed or deleted. */
    private moving = new Set<string>()
    /** Of files not shared by a tab, the latest texts that Obsidian read or wrote, oldest first, and the last it wrote. */
    private closed = new Map<string, Closed>()
    /** Saves that have not ended. */
    private saves = new Set<Promise<void>>()
    private stopped = false
    /** When connecting last found no usable daemon. */
    private noDaemonAt = 0

    constructor(private host: Host) {}

    /** Keeps connecting until `stop`. */
    async run() {
        while (!this.stopped) {
            if (!this.rpc) await this.connect()
            await new Promise((r) => window.setTimeout(r, RETRY_MS))
        }
    }

    stop() {
        this.stopped = true
        const rpc = this.rpc
        for (const doc of [...this.docs.values()]) this.drop(doc)
        this.rpc = null
        rpc?.close()
    }

    /** Whether there was no usable daemon a moment ago. */
    private isDown() {
        return Date.now() - this.noDaemonAt < RETRY_MS
    }

    /** Null once connected. */
    private connect(): Promise<Lost | null> {
        if (this.rpc) return Promise.resolve(null)
        return (this.connecting ??= this.tryConnect().finally(() => (this.connecting = null)))
    }

    private async tryConnect(): Promise<Lost | null> {
        const directory = this.host.directory()
        if (!directory) {
            this.host.status("folder not shared")
            return new Lost("this folder is not shared")
        }
        const rpc: Rpc = new Rpc(this.host.command(), directory, (method, params) => this.onNotification(rpc, method, params), () => this.onLost(rpc))
        try {
            rpc.namesEdits = (await rpc.request("daemonWriter", {namedEdits: true}))?.namedEdits === 1
        } catch (e) {
            rpc.close()
            // A `teamtypev` that is too old refuses, or just ends.
            const lost = e instanceof Lost ? e : new Lost("needs an update of teamtypev")
            this.host.status(lost.message)
            if (!lost.isStuck) this.noDaemonAt = Date.now()
            return lost
        }
        if (this.stopped) {
            rpc.close()
            return new Lost("stopped")
        }
        this.rpc = rpc
        this.refused.clear()
        this.host.status("connected")
        for (const doc of this.docs.values()) void this.start(doc, rpc)
        this.host.syncTabs()
        return null
    }

    private onLost(rpc: Rpc) {
        if (this.rpc !== rpc) return
        this.rpc = null
        this.host.status("not running")
        for (const doc of this.docs.values()) {
            if (doc.live) {
                const texts = this.maybeOnDisk(doc)
                doc.diskBases = () => texts
            }
            doc.live = null
            for (const view of doc.views) view.dispatch({effects: clearRemoteCursors.of(null)})
        }
    }

    // Tabs

    /** The shared text of an open file, or undefined if it is not shared. */
    text(path: string): string | undefined {
        return this.docs.get(path)?.text.toString()
    }

    /** As `text`, for a program, which may write later what it made from it. */
    read(path: string): string | undefined {
        const doc = this.docs.get(path)
        if (doc && !doc.read.at(-1)?.eq(doc.text)) doc.read = [...doc.read, doc.text].slice(-N_READ)
        return doc?.text.toString()
    }

    pathOf(view: EditorView): string | undefined {
        return this.byView.get(view)?.path
    }

    views(): EditorView[] {
        return [...this.byView.keys()]
    }

    /**
     * Shares `path` as shown in `view`. `base()` is the text that Obsidian last read or wrote on
     * disk, or null if `view` no longer shows the file or is saving it; what differs in the editor was typed since.
     */
    attach(view: EditorView, path: string, base: () => string | null) {
        if (this.byView.has(view) || this.isMoving(path)) return
        const doc = this.docs.get(path)
        if (doc) this.join(doc, view, base())
        else if (this.canShare(path)) void this.enqueue(path, () => this.share(view, path, base))
    }

    private async share(view: EditorView, path: string, base: () => string | null) {
        if (this.byView.has(view) || !this.canShare(path)) return
        // `open` would create a file that was deleted meanwhile.
        if (!existsSync(path)) return
        const disk = readFileSync(path, "utf8")
        const onDisk = base()
        if (onDisk === null || this.byView.has(view) || !this.canShare(path)) return
        const doc = this.docs.get(path)
        if (doc) return this.join(doc, view, onDisk)
        if (disk.includes("\r")) {
            if (!this.rpc) return
            this.refused.add(path)
            this.host.notice(`TeamTypeV: ${path} has Windows line endings, so others see your changes only when Obsidian saves it. Convert it to Unix line endings to edit it live.`)
            return
        }
        const [saved, older] = [toText(disk), (this.closed.get(path)?.texts ?? []).map(toText)]
        // Another tab may have brought the editor text that it saved since this one read the file.
        const text = mergeInto(saved, [toText(onDisk), ...older], view.state.doc).apply(saved)
        const fresh: Doc = {path, uri: pathToFileURL(path).toString(), views: new Set([view]), text, base: saved, disk: saved, diskBases: null, recent: [text], n_own: 1, written: older, read: [], unanswered: [], baseBeforeDisk: null, live: null, opening: null, saving: null, n_refused: 0}
        this.docs.set(path, fresh)
        this.byView.set(view, fresh)
        this.showText(fresh)
        if (this.rpc) await this.start(fresh, this.rpc)
    }

    /**
     * The file of a shared `path` changed on disk. A daemon sends the changes, so look for one first: when
     * only the connection ended, it goes on writing the file, and merging that by comparing texts can mix up words.
     */
    async onDisk(path: string) {
        const doc = this.docs.get(path)
        if (!doc) return
        if (!doc.live && !this.readText(path)?.eq(doc.disk)) {
            const lost = this.isDown() ? null : await this.connect()
            if (this.rpc) await doc.opening
            // `teamtypev save` knows which of our edits an ended daemon wrote there; comparing texts can only guess.
            else if (!lost?.isStuck && (await this.saveOffline(doc, () => this.takeDisk(doc)))) return
        }
        if (this.docs.get(path) === doc) this.takeDisk(doc)
    }

    /**
     * The text on disk now. Never wait between reading and using it: we may save newer text meanwhile, and the older one would then
     * look like a change by others, which deletes what was typed since.
     */
    private readText(path: string): Text | null {
        return existsSync(path) ? toText(readFileSync(path, "utf8").replace(/\r\n?/g, "\n")) : null
    }

    private takeDisk(doc: Doc): boolean {
        const read = this.readText(doc.path)
        if (read) this.mergeDisk(doc, read)
        return true
    }

    /** Texts newer than `disk` that the daemon may write now; `recent` alone can be too short while many edits wait for answers. */
    private maybeOnDisk(doc: Doc): Text[] {
        const later = doc.recent.slice(doc.recent.findIndex((t) => t.eq(doc.disk)) + 1)
        return [...[doc.base, ...doc.unanswered.map((edit) => edit.text)].filter((t) => !isIn(later, t)), ...later]
    }

    /** Without a connection, the changes of other programs come from the disk. */
    private mergeDisk(doc: Doc, read: Text) {
        if (doc.live) {
            // Others' text that the daemon wrote but has not sent yet would be lost if the daemon died now and this counted as seen.
            if (isIn(doc.recent, read)) doc.disk = read
            return
        }
        if (read.eq(doc.disk)) return
        // The daemon may have written what it had already sent.
        const later = doc.diskBases?.() ?? this.maybeOnDisk(doc)
        const bases = [doc.disk, ...later]
        doc.baseBeforeDisk ??= doc.base
        doc.base = mergeInto(doc.base, bases, read, DELETION_BY_DAEMON).apply(doc.base)
        const before = doc.text
        const changes = mergeInto(before, bases, read, DELETION_BY_DAEMON)
        if (!changes.empty) {
            this.setText(doc, changes.apply(before), "remote")
            this.showText(doc, changes)
        }
        doc.diskBases = () => (changes.empty ? later : later.map((text) => changes.map(ChangeSet.of(diffTexts(before, text), before.length)).apply(text)))
        doc.disk = read
    }

    /** One more editor of a shared file, also while there is no connection. */
    private join(doc: Doc, view: EditorView, onDisk: string | null) {
        if (onDisk === null) return
        // Another editor of the file may already have brought it a shared text.
        const typed = mergeInto(doc.text, [toText(onDisk), ...doc.recent], view.state.doc)
        this.edit(doc, typed)
        doc.views.add(view)
        this.byView.set(view, doc)
        this.showText(doc)
    }

    /** `view` no longer shows its file. The last one gives the file back to the daemon. */
    detach(view: EditorView) {
        const doc = this.byView.get(view)
        if (!doc) return
        this.byView.delete(view)
        doc.views.delete(view)
        this.host.released(view, doc.path, this.savedText(doc))
        if (doc.views.size) return
        // A file that was deleted must not come back.
        if ((doc.text.eq(doc.base) && !doc.unanswered.length) || !existsSync(doc.path)) return this.drop(doc)
        // The daemon may not have what was typed last, and if it ends now, nobody else would send it.
        void this.save(doc).then(
            () => !doc.views.size && this.docs.get(doc.path) === doc && this.drop(doc),
            (e) => this.host.notice(`TeamTypeV has not saved ${doc.path} yet: ${e.message}. It goes on trying while Obsidian runs.`),
        )
    }

    /** What the daemon has or, over the same connection, gets before anything sent later. */
    private savedText(doc: Doc): string {
        return (doc.live ? doc.text : doc.base).toString()
    }

    /** Ends sharing `doc`. Obsidian saves its editors on disk from now on. */
    private drop(doc: Doc) {
        this.docs.delete(doc.path)
        // Programs may still go on from these.
        const texts = [...new Set([...doc.recent, ...doc.written, ...doc.read].map(String))]
        const n_max = Math.max(N_CLOSED_TEXTS, Math.min(texts.length, Math.floor(MAX_CLOSED_CHARS / (doc.text.length + 1))))
        this.closed.delete(doc.path)
        this.closed.set(doc.path, {texts: texts.slice(-n_max), n_max, until: Date.now() + CLOSED_RECENTLY_MS})
        for (const [path, known] of this.closed) this.closed.set(path, trimmed(known))
        for (const view of doc.views) {
            this.byView.delete(view)
            this.host.released(view, doc.path, this.savedText(doc))
            view.dispatch({effects: clearRemoteCursors.of(null)})
        }
        const rpc = doc.live?.rpc
        doc.live = null
        if (rpc) void this.enqueue(doc.path, () => rpc.request("close", {uri: doc.uri}).catch(() => {}))
    }

    /** Opens the file, after finding out which unanswered edits the daemon has: sent again, those would be there twice. */
    private async start(doc: Doc, rpc: Rpc) {
        doc.live = null
        if (doc.saving || (rpc.namesEdits && doc.unanswered.length)) {
            const opening = this.settleUnanswered(doc, rpc).finally(() => doc.opening === opening && (doc.opening = null))
            await (doc.opening = opening)
            if (this.rpc !== rpc || this.docs.get(doc.path) !== doc) return
        }
        await this.open(doc, rpc)
    }

    /**
     * Makes `base` the text after the last edit that the daemon has. It takes no more edits of that session from an older connection.
     * A daemon that does not know the session, as it started anew, answers null: `base` stays, and edits may be there twice.
     */
    private async settleUnanswered(doc: Doc, rpc: Rpc) {
        while (doc.saving) await doc.saving
        if (!rpc.namesEdits || !doc.unanswered.length) return
        try {
            const {n} = await rpc.request("applied", {uri: doc.uri, session: doc.unanswered[0].session})
            const text = doc.unanswered.find((edit) => edit.n === n)?.text
            if (text) doc.base = this.withDisk(doc, text)
            doc.unanswered = []
        } catch {
            // The connection ended, so the next one asks again; or it was refused, and a text twice is better than none.
        }
    }

    /** An unanswered `text` as if the daemon had it, with what came into `base` from the disk. */
    private withDisk(doc: Doc, text: Text): Text {
        return doc.baseBeforeDisk ? mergeInto(text, [doc.baseBeforeDisk], doc.base).apply(text) : text
    }

    /** Opens the file from `doc.base`, then sends what the editor has beyond it. The daemon merges and answers with the rest. */
    private async open(doc: Doc, rpc: Rpc) {
        const live: Live = {rpc, session: crypto.randomUUID(), sent: 0, received: 0, held: []}
        doc.live = live
        doc.unanswered = []
        doc.baseBeforeDisk = doc.diskBases = null
        const opened = rpc.request("open", {uri: doc.uri, content: wellFormed(doc.base.toString()), daemonWrites: true, ...(rpc.namesEdits && {session: live.session})})
        this.sendChanges(doc, doc.base, diffTexts(doc.base, doc.text))
        try {
            await opened
        } catch (e) {
            if (!(e instanceof Refused) || doc.live !== live) return
            this.refuse(doc.path, e)
            doc.live = null
            this.drop(doc)
        }
    }

    /** An ignored file is silently left to Obsidian; Git holds files back only for a moment. */
    private refuse(path: string, e: Refused) {
        this.refused.add(path)
        if (GIT_RUNNING.test(e.message)) {
            window.setTimeout(() => {
                this.refused.delete(path)
                this.host.syncTabs()
            }, RETRY_MS)
        } else if (!IGNORED.test(e.message)) this.host.notice(`TeamTypeV cannot share ${path}: ${e.message}`)
    }

    private enqueue<T>(path: string, work: () => Promise<T>): Promise<T> {
        const done = (this.queues.get(path) ?? Promise.resolve()).then(work)
        const settled = done.catch(() => {}).then(() => {
            if (this.queues.get(path) === settled) this.queues.delete(path)
        })
        this.queues.set(path, settled)
        return done
    }

    // Edits

    /** Wired as a CodeMirror update listener. */
    onUpdate(update: ViewUpdate) {
        const doc = this.byView.get(update.view)
        if (!doc) return
        const own = update.transactions.filter((tr) => !tr.annotation(synced))
        for (const tr of own) {
            if (!tr.docChanged) continue
            this.setText(doc, tr.newDoc, "own")
            this.sendChanges(doc, tr.startState.doc, transactionChanges(tr.startState.doc, tr.changes, tr.newDoc))
        }
        if (own.some((tr) => tr.docChanged)) this.showText(doc)
        if (doc.live && own.some((tr) => tr.docChanged || tr.selection)) {
            const d = update.state.doc
            const ranges: Range[] = update.state.selection.ranges.map((r) => ({start: offset2pos(d, r.anchor), end: offset2pos(d, r.head)}))
            doc.live.rpc.notify("cursor", {uri: doc.uri, ranges})
        }
    }

    private setText(doc: Doc, text: Text, from: "own" | "remote") {
        doc.text = text
        doc.recent = [...doc.recent, text].slice(-N_RECENT_TEXTS)
        doc.n_own = from === "remote" ? 1 : doc.n_own + 1
    }

    /** Brings every editor of `doc` to its text. Not undoable: undo takes back only what was typed in that editor. */
    private showText(doc: Doc, changes?: ChangeSet) {
        for (const view of doc.views) {
            const shown = view.state.doc
            const brought = !shown.eq(doc.text)
            if (brought) {
                const fits = changes && changes.length === shown.length && changes.apply(shown).eq(doc.text)
                view.dispatch({changes: fits ? changes : diffTexts(shown, doc.text), annotations: [synced.of(true), Transaction.addToHistory.of(false)]})
            }
            this.host.shown(view, brought)
        }
    }

    /** The daemon takes one change per edit. */
    private sendChanges(doc: Doc, before: Text, changes: Change[]) {
        const live = doc.live
        if (!live) return
        for (const {delta, after} of toEdits(before, changes)) {
            const n = ++live.sent
            const {session} = live
            doc.unanswered.push({session, n, text: after})
            live.rpc.request("edit", {uri: doc.uri, revision: live.received, delta: [delta], ...(live.rpc.namesEdits && {session, n})}).then(
                () => this.onAnswered(doc, live, n),
                (e) => this.onEditFailed(doc, live, e),
            )
        }
    }

    private onAnswered(doc: Doc, live: Live, n: number) {
        if (doc.live !== live) return
        doc.n_refused = 0
        // Answers come in order; those before a remote edit are settled already.
        if (doc.unanswered[0]?.n === n) doc.base = doc.unanswered.shift()!.text
    }

    /** After a refused edit the daemon has forgotten the file for this editor: open it again. */
    private onEditFailed(doc: Doc, live: Live, e: unknown) {
        if (!(e instanceof Refused) || doc.live !== live) return
        if (++doc.n_refused <= MAX_REFUSED) return void this.start(doc, live.rpc)
        this.refused.add(doc.path)
        this.host.notice(`TeamTypeV stopped sharing ${doc.path}: ${e.message}`)
        doc.live = null
        this.drop(doc)
    }

    private onNotification(rpc: Rpc, method: string, p: any) {
        const doc = this.docs.get(fileURLToPath(p.uri))
        const live = doc?.live
        if (!doc || live?.rpc !== rpc) return
        if (method === "cursor") return this.showCursor(doc, p)
        if (method !== "edit") return
        live.held.push({revision: p.revision, delta: p.delta})
        if (live.held.length === 1) this.applyHeld(doc, live)
    }

    /**
     * Changing the text under an input method breaks what it composes, so remote edits wait for its
     * end. Those that no longer fit are dropped by their revision, and the daemon sends them anew.
     */
    private applyHeld(doc: Doc, live: Live) {
        if (doc.live !== live) return
        if ([...doc.views].some((v) => v.composing)) {
            window.setTimeout(() => this.applyHeld(doc, live), COMPOSITION_POLL_MS)
            return
        }
        for (const {revision, delta} of live.held.splice(0)) {
            if (doc.live === live && revision === live.sent) this.applyRemoteEdit(doc, live, delta)
        }
    }

    private applyRemoteEdit(doc: Doc, live: Live, delta: Delta[]) {
        if (delta.some((d) => d.replacement.includes("\r"))) {
            this.refused.add(doc.path)
            this.host.notice(`TeamTypeV stopped sharing ${doc.path} live: somebody gave it Windows line endings.`)
            return this.drop(doc)
        }
        const changes = ChangeSet.of(deltas2specs(doc.text, delta), doc.text.length)
        this.setText(doc, changes.apply(doc.text), "remote")
        live.received += 1
        // The daemon had handled every sent edit when it made this one.
        doc.base = doc.text
        doc.unanswered = []
        this.showText(doc, changes)
    }

    private showCursor(doc: Doc, p: {userid: string; name?: string; ranges: Range[]}) {
        const ranges = p.ranges.map((r) => ({anchor: pos2offsetClamped(doc.text, r.start), head: pos2offsetClamped(doc.text, r.end)}))
        for (const view of doc.views) view.dispatch({effects: setRemoteCursor.of({userid: p.userid, name: p.name || "?", ranges})})
    }

    // Files, for `hookAdapter`

    /**
     * Obsidian writes `data` to an open shared file. It may be made from an older text; what it adds
     * to that one is added to the current text.
     */
    async write(path: string, data: string, saver?: Saving) {
        const doc = this.docs.get(path)!
        const written = toText(data.replace(/\r\n?/g, "\n"))
        if (!saver) {
            this.edit(doc, this.fromProgram(doc, written))
            doc.written = [...doc.written, written].slice(-N_WRITTEN)
        } else if (!saver.isTab) this.merge(path, saver.base, data)
        else if (!isIn(doc.recent, written)) this.edit(doc, mergeInto(doc.text, [doc.text, ...doc.recent, toText(saver.base)], written))
        await this.save(doc)
    }

    /** Somebody made `data` from `base`. */
    merge(path: string, base: string, data: string) {
        const doc = this.docs.get(path)!
        this.edit(doc, mergeInto(doc.text, [toText(base)], toText(data)))
    }

    /** Text from an editor in Obsidian that is neither a tab nor a card. */
    onOtherEditor(path: string, data: string) {
        const doc = this.docs.get(path)!
        this.edit(doc, this.fromProgram(doc, toText(data)))
    }

    /** What a program changed that wrote `written`. */
    private fromProgram(doc: Doc, written: Text): ChangeSet {
        // An earlier text, brought back on purpose if only this side made changes since; else maybe just written as read.
        if (isIn(doc.recent.slice(-doc.n_own), written)) return mergeInto(doc.text, [doc.text], written)
        return mergeInto(doc.text, [doc.text, ...doc.recent, ...doc.written, ...doc.read], written)
    }

    /** A program changes the text of an open shared file. Returns the new text. */
    async change(path: string, change: (text: string) => string): Promise<string> {
        const doc = this.docs.get(path)!
        const text = change(doc.text.toString())
        this.edit(doc, ChangeSet.of(diffTexts(doc.text, toText(text.replace(/\r\n?/g, "\n"))), doc.text.length))
        await this.save(doc)
        return text
    }

    /** As if typed: `onUpdate` sends it. */
    private edit(doc: Doc, changes: ChangeSet) {
        if (changes.empty) return
        const [view] = doc.views
        if (view) return view.dispatch({changes})
        const before = doc.text
        this.setText(doc, changes.apply(before), "own")
        this.sendChanges(doc, before, transactionChanges(before, changes, doc.text))
    }

    /** Resolves once no save is running, whether they worked or not. */
    async saved() {
        while (this.saves.size) await Promise.allSettled(this.saves)
    }

    private save(doc: Doc): Promise<void> {
        const saving = this.saveNow(doc).finally(() => this.saves.delete(saving))
        this.saves.add(saving)
        return saving
    }

    /** The daemon writes the file, or `teamtypev save` without one. Only if neither can does Obsidian: a daemon then takes what is on the disk. */
    private async saveNow(doc: Doc) {
        for (let attempt = 0; attempt < 3; attempt++) {
            const lost = await this.connect()
            if (!lost) {
                await doc.opening
                if (this.docs.get(doc.path) !== doc) return
                if (!doc.live) continue
                try {
                    return await doc.live.rpc.request("save", {uri: doc.uri})
                } catch (e) {
                    if (e instanceof Refused) throw e
                    continue
                }
            }
            if (lost.isStuck) throw new Error(`TeamTypeV ${lost.message}`)
            if ((await this.saveOffline(doc, () => this.writeDisk(doc))) || this.docs.get(doc.path) !== doc) return
        }
        throw new Error("the connection to TeamTypeV keeps ending")
    }

    /** False if other programs kept writing the file. */
    private writeDisk(doc: Doc): boolean {
        for (let n_writes = 0; n_writes < N_DISK_WRITES; n_writes++) {
            let text = doc.text
            const isThere = this.host.changeDisk(doc.path, (old) => {
                if (old !== null) this.mergeDisk(doc, toText(old.replace(/\r\n?/g, "\n")))
                text = doc.text
                return text.toString()
            })
            // Else a daemon that started or ends wrote meanwhile: `base` must not have text that it never saw.
            if (!isThere) continue
            doc.base = doc.disk = text
            doc.unanswered = []
            doc.baseBeforeDisk = doc.diskBases = null
            return true
        }
        return false
    }

    /**
     * Without a connection: brings file and editors together by `teamtypev save`, or if that fails, by `orElse`.
     * False if neither worked, or there is a connection now. One at a time, as both would bring the same text to the daemon.
     */
    private async saveOffline(doc: Doc, orElse: () => boolean): Promise<boolean> {
        while (doc.saving) await doc.saving
        if (this.rpc || this.docs.get(doc.path) !== doc) return false
        if (doc.text.eq(doc.base) && !doc.unanswered.length && this.readText(doc.path)?.eq(doc.text)) return true
        doc.saving = this.runSave(doc)
            .then((isDone) => isDone || (!this.rpc && this.docs.get(doc.path) === doc && orElse()))
            .finally(() => (doc.saving = null))
        return doc.saving
    }

    private async runSave(doc: Doc): Promise<boolean> {
        const directory = this.host.directory()
        // A file that was deleted is for the caller to decide about.
        if (!directory || !existsSync(doc.path)) return false
        const {unanswered} = doc
        const text = wellFormed(doc.text.toString())
        const isDone = await saveWithoutDaemon(this.host.command(), directory, doc.path, {
            base: wellFormed(doc.base.toString()),
            text,
            ...(unanswered.length && {session: unanswered[0].session, sent: Object.fromEntries(unanswered.map((edit) => [edit.n, wellFormed(this.withDisk(doc, edit.text).toString())]))}),
        })
        const merged = isDone && this.readText(doc.path)
        if (!merged) return false
        if (this.docs.get(doc.path) !== doc) return true
        doc.base = doc.disk = merged
        doc.unanswered = []
        doc.baseBeforeDisk = doc.diskBases = null
        // What was typed meanwhile stays.
        const changes = mergeInto(doc.text, [toText(text)], merged, DELETION_BY_DAEMON)
        if (!changes.empty) {
            this.setText(doc, changes.apply(doc.text), "remote")
            this.showText(doc, changes)
        }
        return true
    }

    /** Whether the vault is in a shared folder. If not, Obsidian works as without this plugin. */
    isActive() {
        return this.host.directory() !== null
    }

    /** Without a connection too: once there is one, the daemon gets the changes made until then. */
    canShare(path: string) {
        return this.isActive() && !this.refused.has(path) && !this.isMoving(path)
    }

    /**
     * Changes an existing file without a tab, through the daemon if it runs, merged with what others do.
     * `change` gets the text on disk. Returns the new text, or null if it must be done on disk;
     * `change` was then not called.
     */
    changeClosed(path: string, change: (disk: string) => string): Promise<string | null> {
        return this.enqueue(path, () => (this.docs.has(path) ? this.change(path, change) : this.changeUnshared(path, change)))
    }

    private async changeUnshared(path: string, change: (disk: string) => string): Promise<string | null> {
        if (!existsSync(path)) return null
        // A daemon that still runs could write the file at the same moment, so ask it first, but not for each of many files.
        const lost = this.isDown() && !this.rpc ? null : await this.connect()
        if (lost?.isStuck) throw new Error(`TeamTypeV ${lost.message}`)
        const rpc = this.rpc
        if (!rpc) return this.changeOffline(path, change)
        const disk = readFileSync(path, "utf8")
        if (disk.includes("\r")) return null
        const uri = pathToFileURL(path).toString()
        try {
            await rpc.request("open", {uri, content: wellFormed(disk), daemonWrites: true})
        } catch (e) {
            if (e instanceof Refused) this.refuse(path, e)
            return null
        }
        try {
            const data = change(disk)
            const before = toText(disk)
            for (const {delta} of toEdits(before, diffTexts(before, toText(data.replace(/\r\n?/g, "\n"))))) {
                await rpc.request("edit", {uri, revision: 0, delta: [delta]})
            }
            await rpc.request("save", {uri})
            return data
        } finally {
            await rpc.request("close", {uri}).catch(() => {})
        }
    }

    /** The disk may have changes of others that `change` was not made from, from before the connection ended. */
    private changeOffline(path: string, change: (disk: string) => string): string | null {
        for (let n_writes = 0; n_writes < N_DISK_WRITES; n_writes++) {
            let data: string | null = null
            const isThere = this.host.changeDisk(path, (old) => (data = old === null || old.includes("\r") ? null : change(old)))
            if (isThere || data === null) return data
        }
        throw new Error("another program keeps writing the file")
    }

    /**
     * As `changeClosed`, for a whole new text. A tab made it from what it last read or wrote, or from
     * a later text that another one showed it; a program from any text read or written before.
     */
    async writeClosed(path: string, data: string, saver?: Saving): Promise<boolean> {
        const written = toText(data.replace(/\r\n?/g, "\n"))
        const merge = (disk: string) => {
            const known: Pick<Closed, "texts" | "written"> = this.closed.get(path) ?? {texts: []}
            const current = toText(disk)
            const last = saver ? saver.base : known.written
            const later = saver && !saver.isTab ? [] : known.texts.slice(saver ? known.texts.indexOf(saver.base) + 1 : 0)
            const bases = last === disk ? [current] : [toText(last ?? disk), ...later.map(toText)]
            return mergeInto(current, bases, written).apply(current).toString()
        }
        const text = await this.enqueue(path, async () => {
            // Shared since the call.
            if (this.docs.has(path)) return void (await this.write(path, data, saver))
            return this.changeUnshared(path, merge)
        })
        if (text === null) return false
        if (text === undefined) return true
        if (text !== data) this.noteClosed(path, text)
        this.noteClosed(path, data, true)
        return true
    }

    /** Obsidian read or wrote a file that is not shared by a tab. */
    noteClosed(path: string, text: string, isWritten = false) {
        const known = this.closed.get(path) ?? {texts: [], n_max: N_CLOSED_TEXTS, until: 0}
        this.closed.delete(path)
        this.closed.set(path, trimmed({...known, written: isWritten ? text : known.written, texts: [...known.texts.filter((t) => t !== text), text]}))
        if (this.closed.size > N_CLOSED) this.closed.delete(this.closed.keys().next().value!)
    }

    /** Runs `work`, which renames or deletes `path`, with no file in it shared. Tabs are shared again at their new path. */
    async move<T>(path: string, work: () => Promise<T>): Promise<T> {
        const inside = [...this.docs.values()].filter((d) => isWithin(d.path, path))
        for (const doc of inside) await this.save(doc)
        this.moving.add(path)
        for (const doc of inside) if (this.docs.get(doc.path) === doc) this.drop(doc)
        try {
            await Promise.all([...this.queues].filter(([p]) => isWithin(p, path)).map(([, q]) => q))
            return await work()
        } finally {
            this.moving.delete(path)
            this.host.syncTabs()
        }
    }

    private isMoving(path: string) {
        return [...this.moving].some((m) => isWithin(path, m))
    }

    /** An ignore file may have changed. */
    forgetRefused() {
        this.refused.clear()
    }
}

const isIn = (texts: Text[], text: Text) => texts.some((t) => t.eq(text))
const isWithin = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)
