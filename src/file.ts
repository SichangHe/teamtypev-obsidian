// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import * as fs from "fs"

/**
 * Changes `file` in place, so that nothing a daemon writes at the same moment is lost. A daemon always puts a new file
 * in its place: then this writes into the replaced one, which was read through the same handle, and tells so.
 * `change` gets the text, or null without a file, and may be called again if the text changed meanwhile. If it returns
 * null, nothing is written. Returns whether `file` now has the new text; without waiting, so the editors' texts stay the same meanwhile.
 */
export function changeFile(file: string, change: (old: string | null) => string | null): boolean {
    let fd: number
    try {
        fd = fs.openSync(file, "r+")
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
        const text = change(null)
        if (text === null) return false
        try {
            fs.writeFileSync(file, text, {flag: "wx"})
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EEXIST") return false
            throw e
        }
        return fs.readFileSync(file, "utf8") === text
    }
    try {
        const old = readAll(fd)
        const text = change(old.toString())
        // `change` can take long, and other programs may write in place too.
        if (text === null || !readAll(fd).equals(old)) return false
        const data = Buffer.from(text)
        for (let n = 0; n < data.length; ) n += fs.writeSync(fd, data, n, data.length - n, n)
        if (data.length < old.length) fs.ftruncateSync(fd, data.length)
        return fs.existsSync(file) && fs.readFileSync(file).equals(data)
    } finally {
        fs.closeSync(fd)
    }
}

function readAll(fd: number): Buffer {
    const data = Buffer.alloc(fs.fstatSync(fd).size)
    let n = 0
    for (let read = 1; read && n < data.length; n += read) read = fs.readSync(fd, data, n, data.length - n, n)
    return data.subarray(0, n)
}
