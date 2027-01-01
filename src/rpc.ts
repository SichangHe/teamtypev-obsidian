// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {ChildProcess, spawn} from "child_process"
import {existsSync} from "fs"
import * as path from "path"

/** The daemon answered with an error. */
export class Refused extends Error {}

/** The connection ended before an answer. `isStuck`: the daemon is there but does not answer. */
export class Lost extends Error {
    constructor(
        message: string,
        readonly isStuck = false,
    ) {
        super(message)
    }
}

type Pending = {resolve: (result: any) => void; reject: (e: Error) => void}

const ANSWER_TIMEOUT_MS = 15000
/** Only for a program that hangs: Obsidian waits for this before it quits. */
export const SAVE_TIMEOUT_MS = 30000
/** How a `teamtypev` ends that does not know the command. */
const USAGE_ERROR = 2
/** Inside the shared folder, all that TeamTypeV has of the notes. Made when the folder is first shared. */
const STORE = ".teamtypev/doc/store"

/** What `teamtypev save` gets; see its `--help`. */
interface SaveInput {
    base: string
    text: string
    session: string
    sent: {session: string; n: number; text: string}[]
}

/**
 * Has `teamtypev save` merge a text into `file` and its history, without a daemon or through one that just started.
 * `failed`: it may have the text or not. `unavailable`: it surely does not, as before TeamTypeV of January 2027, or in a folder that was never shared.
 * Loads the history of the folder, as the start of a daemon does; ends by itself after at most 25 s.
 */
export function saveWithoutDaemon(cmd: string, cwd: string, file: string, input: SaveInput): Promise<"saved" | "failed" | "unavailable"> {
    return new Promise((resolve) => {
        const proc = spawn(cmd, ["save", file], {cwd, stdio: ["pipe", "ignore", "ignore"], timeout: SAVE_TIMEOUT_MS, killSignal: "SIGKILL"})
        // Any other error comes before the end of the program, which is what counts.
        proc.on("error", () => proc.pid === undefined && resolve("unavailable"))
        proc.on("close", (code) => resolve(code === 0 ? "saved" : code === USAGE_ERROR || !existsSync(path.join(cwd, STORE)) ? "unavailable" : "failed"))
        // It may end before it read all.
        proc.stdin.on("error", () => {})
        proc.stdin.end(framed(input))
    })
}

function framed(message: object): string {
    const body = JSON.stringify(message)
    return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
}

/** JSON-RPC with `Content-Length` framing over the stdio of `teamtypev client`. */
export class Rpc {
    private readonly proc: ChildProcess
    private buf = Buffer.alloc(0)
    private nextId = 1
    private pending = new Map<number, Pending>()
    /** Runs while an answer is due, anew after each one: many requests at once may take long together. */
    private timer = 0
    private ended = false
    private closing = false
    /** The daemon saves the session and number of each edit with it, and tells the last number (`applied`). Older ones end the connection when asked. */
    namesEdits = false

    constructor(
        cmd: string,
        cwd: string,
        private onNotification: (method: string, params: any) => void,
        private onLost: (e: Lost) => void,
    ) {
        this.proc = spawn(cmd, ["client"], {cwd, stdio: ["pipe", "pipe", "ignore"]})
        this.proc.stdout!.on("data", (chunk: Buffer) => this.onData(chunk))
        this.proc.on("error", (e) => this.end(new Lost(`cannot run ${cmd}`)))
        this.proc.on("close", () => this.end(new Lost("not running")))
        this.proc.stdin!.on("error", () => {})
    }

    /** The daemon's `result`. */
    request(method: string, params: object): Promise<any> {
        if (this.ended) return Promise.reject(new Lost("TeamTypeV is not connected"))
        const id = this.nextId++
        return new Promise((resolve, reject) => {
            this.pending.set(id, {resolve, reject})
            if (this.pending.size === 1) this.awaitAnswer()
            this.send({jsonrpc: "2.0", id, method, params})
        })
    }

    notify(method: string, params: object) {
        if (!this.ended) this.send({jsonrpc: "2.0", method, params})
    }

    private awaitAnswer() {
        window.clearTimeout(this.timer)
        if (this.pending.size) this.timer = window.setTimeout(() => this.end(new Lost("does not answer", true)), ANSWER_TIMEOUT_MS)
    }

    /** Ends the client once everything sent is answered: the daemon may drop edits of a client that is already gone. */
    close() {
        this.closing = true
        if (!this.pending.size) this.end(new Lost("closed"))
    }

    private end(reason: Lost) {
        if (this.ended) return
        this.ended = true
        window.clearTimeout(this.timer)
        this.proc.kill()
        const pending = [...this.pending.values()]
        this.pending.clear()
        this.onLost(reason)
        for (const p of pending) p.reject(reason)
    }

    private send(msg: object) {
        this.proc.stdin!.write(framed(msg))
    }

    private onData(chunk: Buffer) {
        this.buf = Buffer.concat([this.buf, chunk])
        while (!this.ended) {
            const headEnd = this.buf.indexOf("\r\n\r\n")
            if (headEnd < 0) return
            const len = /Content-Length: *(\d+)/i.exec(this.buf.subarray(0, headEnd).toString("ascii"))
            if (!len) return this.end(new Lost("unreadable answer from teamtypev"))
            const bodyEnd = headEnd + 4 + Number(len[1])
            if (this.buf.length < bodyEnd) return
            const msg = JSON.parse(this.buf.subarray(headEnd + 4, bodyEnd).toString("utf8"))
            this.buf = this.buf.subarray(bodyEnd)
            this.dispatch(msg)
        }
    }

    private dispatch(msg: any) {
        if (msg.method) return this.onNotification(msg.method, msg.params)
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        this.awaitAnswer()
        if (msg.error) p.reject(new Refused(msg.error.message))
        else p.resolve(msg.result)
        if (this.closing) this.close()
    }
}
