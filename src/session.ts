// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {Annotation, ChangeSet, Text, Transaction} from "@codemirror/state"
import {EditorView, ViewUpdate} from "@codemirror/view"
import {existsSync, readFileSync} from "fs"
import {fileURLToPath, pathToFileURL} from "url"
import type {Saving} from "./adapter"
import {clearRemoteCursors, setRemoteCursor} from "./cursors"
import {Lost, Refused, Rpc, SAVE_TIMEOUT_MS, saveWithoutDaemon} from "./rpc"
import {deltas2specs, DELETION_BY_DAEMON, diffTexts, mergeInto, offset2pos, pos2offsetClamped, toEdits, toText, transactionChanges, wellFormed, Change, Delta, Range} from "./text"
import {forgetUnsaved, keepUnsaved, readUnsaved, Sent, setAside} from "./unsaved"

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
    /**
     * Oldest first: edits sent in the latest `open` and not answered, then the runs of `teamtypev save` since that did not succeed.
     * TeamTypeV may have them, also after the connection or the run ended. With a run among them, only TeamTypeV may write the file,
     * and nothing is taken from it, or text could be there twice.
     */
    unanswered: Sent<Text>[]
    /** Whether the disk has `unanswered` and more, for an Obsidian started later: see `keep`. */
    isKept: boolean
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
    /** When to save again what could not be saved. */
    retryAt: number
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
const SAVE_RETRY_MS = 30000
/** So often, text that changed is saved at once although that failed before; then only each `Doc.retryAt`. */
const N_QUICK_RUNS = 20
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

    /** Takes up the notes in `vault` that an earlier Obsidian could not save. Call it before any tab is shared. */
    restore(vault: string) {
        const directory = this.host.directory()
        if (!directory) return
        const {notes, unreadable} = readUnsaved(directory, vault)
        if (unreadable.length) this.host.notice(`TeamTypeV cannot read text that it kept as it could not save it: ${unreadable.join(", ")}`)
        for (const [path, {base, text, sent, runningSince}] of notes) {
            let disk: Text | null
            try {
                disk = this.readText(path)
                if (!disk) this.setAside(directory, path, text)
            } catch (e) {
                console.error("TeamTypeV tries again at the next start", e)
                continue
            }
            if (!disk) continue
            const doc = newDoc(path, toText(text), toText(base))
            // Without this plugin, Obsidian wrote it, and a daemon takes it from there.
            if (disk.eq(doc.text) && !doc.text.eq(doc.base)) {
                forgetUnsaved(directory, path)
                continue
            }
            doc.unanswered = sent.map((edit) => ({...edit, text: toText(edit.text)}))
            doc.isKept = true
            // Obsidian may have ended before its `teamtypev save`.
            const left_ms = runningSince === null ? 0 : Math.min(SAVE_TIMEOUT_MS, runningSince + SAVE_TIMEOUT_MS - Date.now())
            if (left_ms > 0) {
                doc.saving = new Promise<boolean>((r) => window.setTimeout(() => r(false), left_ms)).finally(() => (doc.saving = null))
            }
            this.docs.set(path, doc)
        }
    }

    /** The note at `path` is gone, and `text` of it was never saved. */
    private setAside(directory: string, path: string, text: string) {
        this.host.notice(`TeamTypeV could not save ${path} before, and now it is gone. Its text is in ${setAside(directory, path, text)}`)
    }

    /** Keeps connecting until `stop`. */
    async run() {
        // Obsidian takes their text for saved.
        for (const doc of this.docs.values()) if (doc.isKept) this.saveLeft(doc)
        while (!this.stopped) {
            for (const doc of this.docs.values()) if (Date.now() >= doc.retryAt) this.saveLeft(doc, true)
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
        const fresh = newDoc(path, text, saved)
        fresh.views.add(view)
        fresh.written = older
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
        // While a daemon hangs, nobody can tell which of our edits it wrote there.
        if (this.docs.get(path) === doc && (doc.live || !doc.unanswered.length)) this.takeDisk(doc)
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
        const isDeleted = !existsSync(doc.path)
        if (isDeleted) this.forget(doc)
        if (isDeleted || (doc.text.eq(doc.base) && !doc.unanswered.length)) return this.drop(doc)
        this.saveLeft(doc)
    }

    /** TeamTypeV may not have what was typed last in `doc`, and if the daemon ends now, nobody else would send it. */
    private saveLeft(doc: Doc, isRetry = false) {
        doc.retryAt = Infinity
        const directory = this.host.directory()
        if (directory && doc.isKept && !doc.views.size && !existsSync(doc.path)) {
            try {
                this.setAside(directory, doc.path, doc.text.toString())
                doc.isKept = false
                this.drop(doc)
            } catch {
                this.retryLater(doc)
            }
            return
        }
        // The daemon refused it before.
        if (this.rpc && !doc.live && !doc.opening) void this.start(doc, this.rpc)
        void this.save(doc).then(
            () => !doc.views.size && this.docs.get(doc.path) === doc && this.drop(doc),
            (e) => {
                this.retryLater(doc)
                if (!isRetry) this.host.notice(`TeamTypeV has not saved ${doc.path} yet: ${e.message}. It goes on trying while Obsidian runs.`)
            },
        )
    }

    /** Ever more rarely: each run of `teamtypev save` needs the texts of all that failed. */
    private retryLater(doc: Doc) {
        doc.retryAt = Date.now() + SAVE_RETRY_MS * Math.max(1, countRuns(doc))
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
        // Obsidian writes the text of its editors now.
        if (doc.views.size && !this.stopped) this.forget(doc)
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
     * Makes `base` the text after the last edit that the daemon has. It takes no more edits of these sessions from elsewhere.
     * A daemon that does not know a session answers null: then it has none of its edits, or started anew without `save`, and edits may be there twice.
     */
    private async settleUnanswered(doc: Doc, rpc: Rpc) {
        while (doc.saving) await doc.saving
        if (!rpc.namesEdits || !doc.unanswered.length) return
        try {
            let base = doc.base
            for (const session of new Set(doc.unanswered.map((edit) => edit.session))) {
                const {n} = await rpc.request("applied", {uri: doc.uri, session})
                const last = n === null ? undefined : doc.unanswered.findLast((edit) => edit.session === session && edit.n <= n)
                if (last) base = this.withDisk(doc, last.text)
            }
            doc.base = base
            doc.unanswered = []
            doc.baseBeforeDisk = null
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
        doc.baseBeforeDisk = doc.diskBases = null
        if (doc.isKept) {
            // `open` makes the daemon forget what was asked about.
            doc.unanswered = toEdits(doc.base, diffTexts(doc.base, doc.text)).map(({after}, i) => ({session: live.session, n: i + 1, text: after}))
            // Older text must not stay there: the daemon would get it again.
            if (!this.keep(doc, null)) this.forget(doc)
        }
        doc.unanswered = []
        const opened = rpc.request("open", {uri: doc.uri, content: wellFormed(doc.base.toString()), daemonWrites: true, ...(rpc.namesEdits && {session: live.session})})
        this.sendChanges(doc, doc.base, diffTexts(doc.base, doc.text))
        try {
            await opened
            // Else Obsidian would write over the file once no tab shares it.
            this.refused.delete(doc.path)
            if (doc.live === live) this.forgetAnswered(doc)
        } catch (e) {
            if (!(e instanceof Refused) || doc.live !== live) return
            this.refuse(doc.path, e)
            doc.live = null
            // Without a tab, nobody else has the text.
            if (doc.isKept && !doc.views.size) this.retryLater(doc)
            else this.drop(doc)
        }
    }

    /** An ignored file is silently left to Obsidian; Git holds files back only for a moment. */
    private refuse(path: string, e: Refused) {
        const isKnown = this.refused.has(path)
        this.refused.add(path)
        if (GIT_RUNNING.test(e.message)) {
            window.setTimeout(() => {
                this.refused.delete(path)
                this.host.syncTabs()
            }, RETRY_MS)
        } else if (!isKnown && !IGNORED.test(e.message)) this.host.notice(`TeamTypeV cannot share ${path}: ${e.message}`)
    }

    /** Writes what an Obsidian started later needs to save `doc`, all its unanswered texts included. False if the disk does not take it. */
    private keep(doc: Doc, runningSince: number | null): boolean {
        const directory = this.host.directory()
        if (!directory) return false
        try {
            keepUnsaved(directory, doc.path, {base: doc.base.toString(), text: doc.text.toString(), sent: doc.unanswered.map((edit) => ({...edit, text: edit.text.toString()})), runningSince})
            return (doc.isKept = true)
        } catch (e) {
            console.error("TeamTypeV could not keep unsaved text", e)
            return false
        }
    }

    private forget(doc: Doc) {
        const directory = doc.isKept && this.host.directory()
        if (directory) forgetUnsaved(directory, doc.path)
        doc.isKept = false
    }

    /** The daemon has all of `unanswered` now. */
    private forgetAnswered(doc: Doc) {
        if (doc.isKept && !doc.unanswered.length) this.forget(doc)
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
        this.forgetAnswered(doc)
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
        this.forgetAnswered(doc)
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

    /** The daemon writes the file, or `teamtypev save` without one. Only if that command is unavailable does Obsidian: a daemon then takes what is on the disk. */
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
            if (!this.rpc && hasRun(doc)) throw new Error("`teamtypev save` failed. The plugin keeps the text and saves it later")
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
            this.forget(doc)
            return true
        }
        return false
    }

    /**
     * Without a connection: brings file and editors together by `teamtypev save`, or if that command never ran for the text, by `orElse`.
     * False if neither worked, or there is a connection now. One at a time, as both would bring the same text to the daemon.
     */
    private async saveOffline(doc: Doc, orElse: () => boolean): Promise<boolean> {
        while (doc.saving) await doc.saving
        if (this.rpc || this.docs.get(doc.path) !== doc) return false
        if (doc.text.eq(doc.base) && !doc.unanswered.length && this.readText(doc.path)?.eq(doc.text)) return true
        if (countRuns(doc) >= N_QUICK_RUNS && Date.now() < doc.retryAt && doc.retryAt < Infinity) {
            this.keep(doc, null)
            return false
        }
        doc.saving = this.runSave(doc)
            // A file that was deleted has none of our text, so a new one cannot have it twice.
            .then((isDone) => isDone || (!this.rpc && this.docs.get(doc.path) === doc && (!hasRun(doc) || !existsSync(doc.path)) && orElse()))
            .finally(() => (doc.saving = null))
        return doc.saving
    }

    /**
     * One run of `teamtypev save`. However often it fails or is killed, and Obsidian too, each typed character is in the file once in the end:
     * see "`teamtypev save`" in TeamTypeV's `docs/editor-session.md`.
     */
    private async runSave(doc: Doc): Promise<boolean> {
        const directory = this.host.directory()
        // A file that was deleted is for the caller to decide about.
        if (!directory || !existsSync(doc.path)) return false
        const sent = doc.unanswered.map((edit) => (edit.isRun ? edit : {...edit, text: this.withDisk(doc, edit.text)}))
        const run = {session: crypto.randomUUID(), n: 1, text: toText(wellFormed(doc.text.toString())), isRun: true}
        doc.unanswered = [...sent, run]
        doc.baseBeforeDisk = null
        // Without that, text could be there twice if Obsidian ended too.
        const isKept = this.keep(doc, Date.now())
        const outcome = !isKept
            ? "unavailable"
            : await saveWithoutDaemon(this.host.command(), directory, doc.path, {
                  base: wellFormed(doc.base.toString()),
                  text: run.text.toString(),
                  session: run.session,
                  sent: sent.map(({session, n, text}) => ({session, n, text: wellFormed(text.toString())})),
              })
        // Whoever has the note now goes on from what was kept.
        if (this.docs.get(doc.path) !== doc) return outcome === "saved"
        if (outcome !== "saved") {
            if (outcome === "unavailable") doc.unanswered = sent
            if (outcome === "failed") this.retryLater(doc)
            if (hasRun(doc)) this.keep(doc, null)
            else this.forget(doc)
            return false
        }
        doc.base = run.text
        doc.unanswered = []
        doc.diskBases = null
        doc.retryAt = Infinity
        this.forget(doc)
        const merged = this.readText(doc.path)
        if (!merged) return false
        doc.base = doc.disk = merged
        // What was typed meanwhile stays.
        const changes = mergeInto(doc.text, [run.text], merged, DELETION_BY_DAEMON)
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

/** The editors of a file show `text`; `saved` is on the disk, and TeamTypeV has it. */
function newDoc(path: string, text: Text, saved: Text): Doc {
    return {path, uri: pathToFileURL(path).toString(), views: new Set(), text, base: saved, disk: saved, diskBases: null, recent: [text], n_own: 1, written: [], read: [], unanswered: [], isKept: false, baseBeforeDisk: null, live: null, opening: null, saving: null, retryAt: Infinity, n_refused: 0}
}

const countRuns = (doc: Doc) => doc.unanswered.filter((edit) => edit.isRun).length
const hasRun = (doc: Doc) => countRuns(doc) > 0
const isIn = (texts: Text[], text: Text) => texts.some((t) => t.eq(text))
const isWithin = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)
