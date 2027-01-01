// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {createHash} from "crypto"
import * as fs from "fs"
import * as path from "path"

/** Inside the shared folder, where TeamTypeV keeps its own data: nobody else gets it. */
const FOLDER = ".teamtypev/obsidian"

/** An edit, or a run of `teamtypev save`, that TeamTypeV may have or not. */
export interface Sent<T> {
    session: string
    n: number
    /** The editor's text right after it. */
    text: T
    /** Whether it is a run of `teamtypev save`. */
    isRun?: boolean
}

/** What a note needs to be saved by a later Obsidian, with each typed character there once. */
export interface Unsaved {
    /** The text last in common with TeamTypeV. */
    base: string
    text: string
    /** Oldest first. */
    sent: Sent<string>[]
    /** When the last run of `teamtypev save` started, unless it has ended. */
    runningSince: number | null
}

/** By the path inside the shared folder, which may be moved. */
const idOf = (directory: string, note: string) => createHash("sha256").update(path.relative(directory, note)).digest("hex")
const fileOf = (directory: string, note: string) => path.join(directory, FOLDER, `${idOf(directory, note)}.json`)

/** Replaces what was kept for `note`; on the disk when it returns. Writes all texts in `unsaved`. Throws if the disk is full, for example. */
export function keepUnsaved(directory: string, note: string, unsaved: Unsaved) {
    const file = fileOf(directory, note)
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700})
    fs.writeFileSync(`${file}.new`, JSON.stringify({note: path.relative(directory, note), ...unsaved}), {mode: 0o600, flush: true})
    fs.renameSync(`${file}.new`, file)
}

export function forgetUnsaved(directory: string, note: string) {
    fs.rmSync(fileOf(directory, note), {force: true})
}

/** For a `note` that is gone: makes `text` a file for the user and forgets the rest, which a new note of that name must not get. Returns the file. */
export function setAside(directory: string, note: string, text: string): string {
    const file = path.join(directory, FOLDER, `${path.basename(note, ".md")} ${idOf(directory, note).slice(0, 8)} ${Date.now()}.md`)
    fs.writeFileSync(file, text, {mode: 0o600, flush: true})
    forgetUnsaved(directory, note)
    return file
}

/** What is kept for the notes in `vault`, by their paths, and the files that cannot be read. */
export function readUnsaved(directory: string, vault: string): {notes: Map<string, Unsaved>; unreadable: string[]} {
    const folder = path.join(directory, FOLDER)
    const notes = new Map<string, Unsaved>()
    const unreadable: string[] = []
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
        if (!name.endsWith(".json")) continue
        const file = path.join(folder, name)
        try {
            const {note, ...unsaved} = JSON.parse(fs.readFileSync(file, "utf8"))
            const full = path.join(directory, note)
            if (full.startsWith(vault + path.sep)) notes.set(full, unsaved)
        } catch {
            unreadable.push(file)
        }
    }
    return {notes, unreadable}
}
