// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {FileSystemAdapter} from "obsidian"
import * as path from "path"
import {Session} from "./session"

const IGNORE_FILES = [".gitignore", ".teamtypevignore"]

/** `FileSystemAdapter` as this plugin uses it, with what Obsidian does not document. */
export interface VaultAdapter extends FileSystemAdapter {
    reconcileInternalFile(p: string): Promise<void>
}

/** Obsidian's File recovery, which it does not document. */
export interface FileRecovery {
    /** Keeps `data` as a version of `p`: right after restoring it with `adapter.write`, or because it may get lost. */
    forceAdd(p: string, data: string): Promise<void>
}

/** Who saves a file, if not a program: the text it wrote is made from `base`, if it is a tab maybe from a later one. */
export interface Saving {
    base: string
    isTab: boolean
}

/**
 * Sends Obsidian's own changes of Markdown text through the daemon instead of the disk, merged with
 * what others type. New files, renames, deletions and attachments stay on the disk, where the
 * daemon notices them: its protocol has no requests for them.
 * `saving`: whose save the `write` being called is, if not a program's. Returns the function that undoes this.
 */
export function hookAdapter(adapter: VaultAdapter, session: Session, abs: (p: string) => string, saving: () => Saving | undefined, recovery: FileRecovery | undefined): () => void {
    const own = {
        read: adapter.read.bind(adapter),
        readBinary: adapter.readBinary.bind(adapter),
        write: adapter.write.bind(adapter),
        append: adapter.append.bind(adapter),
        process: adapter.process.bind(adapter),
        rename: adapter.rename.bind(adapter),
        remove: adapter.remove.bind(adapter),
        rmdir: adapter.rmdir.bind(adapter),
        trashLocal: adapter.trashLocal.bind(adapter),
        trashSystem: adapter.trashSystem.bind(adapter),
    }
    const isShared = (p: string) => session.text(abs(p)) !== undefined
    const canChange = (p: string) => p.endsWith(".md") && session.canShare(abs(p))
    /** What a program just wrote, until the end of the running task. */
    let written: {p: string; data: string} | undefined
    /** False if Obsidian must do it on the disk. */
    const viaDaemon = async (p: string, data: string) => {
        const saver = saving()
        if (isShared(p)) await session.write(abs(p), data, saver)
        else if (!canChange(p) || !(await session.writeClosed(abs(p), data, saver))) return false
        await adapter.reconcileInternalFile(p)
        return true
    }
    const hooked: typeof own = {
        ...own,
        read: async (p) => {
            const shared = session.read(abs(p))
            if (shared !== undefined) return shared
            const text = await own.read(p)
            if (p.endsWith(".md")) session.noteClosed(abs(p), text)
            return text
        },
        // Obsidian indexes notes with this, and then shows what it read in canvas cards.
        readBinary: async (p) => {
            const shared = session.read(abs(p))
            if (shared !== undefined) return new TextEncoder().encode(shared).buffer
            const data = await own.readBinary(p)
            if (p.endsWith(".md")) session.noteClosed(abs(p), new TextDecoder().decode(data))
            return data
        },
        write: async (p, data, options) => {
            const isProgram = !saving()
            if (!(await viaDaemon(p, data))) await own.write(p, data, options)
            if (isProgram) {
                const mine = (written = {p, data})
                window.setTimeout(() => {
                    if (written === mine) written = undefined
                })
            }
            if (IGNORE_FILES.includes(path.basename(p))) session.forgetRefused()
        },
        process: async (p, change, options) => {
            const data = isShared(p) ? await session.change(abs(p), change) : canChange(p) ? await session.changeClosed(abs(p), change) : null
            if (data === null) return own.process(p, change, options)
            await adapter.reconcileInternalFile(p)
            return data
        },
        append: async (p, data, options) => {
            if (!isShared(p)) return own.append(p, data, options)
            await hooked.process(p, (text) => text + data, options)
        },
        rename: (from, to) => session.move(abs(from), () => own.rename(from, to)),
        remove: (p) => session.move(abs(p), () => own.remove(p)),
        rmdir: (p, recursive) => session.move(abs(p), () => own.rmdir(p, recursive)),
        trashLocal: (p) => session.move(abs(p), () => own.trashLocal(p)),
        trashSystem: (p) => session.move(abs(p), () => own.trashSystem(p)),
    }
    for (const [name, hook] of Object.entries(hooked)) {
        const plain = own[name as keyof typeof own] as (...args: unknown[]) => unknown
        ;(adapter as any)[name] = (...args: unknown[]) => (session.isActive() ? (hook as typeof plain) : plain)(...args)
    }
    if (recovery) {
        const {forceAdd} = recovery
        recovery.forceAdd = async (p, data) => {
            const isRestored = session.isActive() && p.endsWith(".md") && written?.p === p && written.data === data
            // `write` took the restored version for an old text that a program saves, and kept what is newer.
            if (isRestored) await hooked.process(p, () => data)
            await forceAdd.call(recovery, p, data)
        }
    }
    return () => {
        if (recovery) delete (recovery as Partial<FileRecovery>).forceAdd
        for (const name of Object.keys(own)) delete (adapter as any)[name]
    }
}
