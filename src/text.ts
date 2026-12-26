// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {diff} from "@codemirror/merge"
import {ChangeSet, ChangeSpec, Text} from "@codemirror/state"

export interface Position {
    line: number
    character: number
}
export interface Range {
    start: Position
    end: Position
}
export interface Delta {
    range: Range
    replacement: string
}
/** One replacement, with offsets in the text it applies to. */
export interface Change {
    from: number
    to: number
    insert: Text
}

/** Bounds the time spent comparing two very different texts; the result is then coarser, never wrong. */
const DIFF_LIMITS = {scanLimit: 1000, timeout: 200}
/** Longer parts are compared by lines first, which stays exact for many changes. */
const BY_LINES_CHARS = 1000
const LINE_DIFF_LIMITS = {scanLimit: 10000, timeout: 200}
/** Time to look for the text that a program's text was made from, among hundreds of a large note. */
const MERGE_MS = 2000

interface Span {
    fromA: number
    toA: number
    fromB: number
    toB: number
}

function spans(a: string, b: string): readonly Span[] {
    let [start, end] = [0, 0]
    const shorter = Math.min(a.length, b.length)
    while (start < shorter && a[start] === b[start]) start++
    while (end < shorter - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    if (shorter - start - end < BY_LINES_CHARS) return diff(a, b, DIFF_LIMITS)
    // Each distinct line becomes one character.
    const ids = new Map<string, number>()
    const encode = (text: string) => {
        const [starts, codes] = [[0], [] as string[]]
        for (const line of text.split(/(?<=\n)/)) {
            if (!ids.has(line)) ids.set(line, ids.size)
            codes.push(String.fromCharCode(ids.get(line)!))
            starts.push(starts.at(-1)! + line.length)
        }
        return {starts, codes: codes.join("")}
    }
    const [x, y] = [encode(a), encode(b)]
    if (ids.size > 0xffff) return diff(a, b, DIFF_LIMITS)
    return diff(x.codes, y.codes, LINE_DIFF_LIMITS).flatMap((c) => {
        const [fromA, toA, fromB, toB] = [x.starts[c.fromA], x.starts[c.toA], y.starts[c.fromB], y.starts[c.toB]]
        return diff(a.slice(fromA, toA), b.slice(fromB, toB), DIFF_LIMITS).map((d) => ({fromA: fromA + d.fromA, toA: fromA + d.toA, fromB: fromB + d.fromB, toB: fromB + d.toB}))
    })
}

export const toText = (s: string) => Text.of(s.split("\n"))

/** Protocol positions count Unicode code points; CodeMirror offsets count UTF-16 units. */
export function offset2pos(doc: Text, offset: number): Position {
    const line = doc.lineAt(offset)
    return {line: line.number - 1, character: Array.from(line.text.slice(0, offset - line.from)).length}
}

/** Throws on a line or character outside `doc`. */
export function pos2offset(doc: Text, pos: Position): number {
    if (pos.line < 0 || pos.line >= doc.lines) throw new Error(`line ${pos.line} outside document`)
    const line = doc.line(pos.line + 1)
    const chars = Array.from(line.text)
    if (pos.character < 0 || pos.character > chars.length) throw new Error(`character ${pos.character} outside line`)
    return line.from + chars.slice(0, pos.character).join("").length
}

/** The nearest offset in `doc`, for cursors that may refer to a slightly different text. */
export function pos2offsetClamped(doc: Text, pos: Position): number {
    if (pos.line >= doc.lines) return doc.length
    const line = doc.line(pos.line + 1)
    return line.from + Array.from(line.text).slice(0, pos.character).join("").length
}

/** JSON cannot carry half of a surrogate pair to the daemon; it becomes U+FFFD, also one character. */
export const wellFormed = (s: string) => Buffer.from(s, "utf8").toString("utf8")

function change2delta(before: Text, {from, to, insert}: Change): Delta {
    return {range: {start: offset2pos(before, from), end: offset2pos(before, to)}, replacement: wellFormed(insert.toString())}
}

export function deltas2specs(doc: Text, deltas: Delta[]): ChangeSpec[] {
    return deltas.map((d) => ({
        from: pos2offset(doc, d.range.start),
        to: pos2offset(doc, d.range.end),
        insert: d.replacement,
    }))
}

function splitsPair(doc: Text, offset: number): boolean {
    if (offset <= 0 || offset >= doc.length) return false
    const [high, low] = [...doc.sliceString(offset - 1, offset + 1).split("")].map((c) => c.charCodeAt(0))
    return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
}

/** The daemon handles 100 edits in half a second, 1000 in 11 s (measured on Dec 26, 2026). */
const MAX_EDITS = 100

/**
 * The edits to send for `changes`, one after the other: from the last place to the first, each keeps
 * the offsets of the next valid. Too many are joined with the text between them, which can repeat
 * what others type there at that moment.
 */
export function toEdits(before: Text, changes: Change[]): {delta: Delta; after: Text}[] {
    const size = Math.ceil(changes.length / MAX_EDITS)
    const joined: Change[] = []
    for (let i = 0; i < changes.length; i += size) {
        joined.push(changes.slice(i, i + size).reduce((a, b) => ({from: a.from, to: b.to, insert: a.insert.append(before.slice(a.to, b.from)).append(b.insert)})))
    }
    let text = before
    return joined.reverse().map((change) => {
        const delta = change2delta(text, change)
        text = text.replace(change.from, change.to, change.insert)
        return {delta, after: text}
    })
}

/** The changes from `before` to `after`, all relative to `before`, in document order. */
export function diffTexts(before: Text, after: Text): Change[] {
    if (before.eq(after)) return []
    const out: Change[] = []
    for (const c of spans(before.toString(), after.toString())) {
        let {fromA, toA, fromB, toB} = c
        if (splitsPair(before, fromA) || splitsPair(after, fromB)) {
            fromA--
            fromB--
        }
        if (splitsPair(before, toA) || splitsPair(after, toB)) {
            toA++
            toB++
        }
        const last = out[out.length - 1]
        if (last && fromA <= last.to) {
            const overlap = last.to - fromA
            last.insert = last.insert.append(after.slice(fromB + overlap, toB))
            last.to = toA
        } else out.push({from: fromA, to: toA, insert: after.slice(fromB, toB)})
    }
    return out
}

/**
 * `written` was made from one of `bases` (at least one: the likeliest, then others, the latest last), which may be older than `current`. Returns the changes to
 * `current` that `written` makes to the base it is closest to, so newer text stays.
 */
export function mergeInto(current: Text, bases: Text[], written: Text): ChangeSet {
    // Deleting counts double: newer text missing from `written` looks deleted.
    const size = (changes: Change[]) => changes.reduce((n, c) => n + 2 * (c.to - c.from) + c.insert.length, 0)
    let [base, own] = [bases[0], diffTexts(bases[0], written)]
    const end = Date.now() + MERGE_MS
    for (const other of bases.slice(1).reverse()) {
        if (Date.now() > end) break
        // The difference in length alone is that much.
        const longer = written.length - other.length
        if (Math.max(longer, -2 * longer) >= size(own)) continue
        const changes = diffTexts(other, written)
        if (size(changes) < size(own)) [base, own] = [other, changes]
    }
    return ChangeSet.of(own, base.length).map(ChangeSet.of(diffTexts(base, current), base.length))
}

/** The changes of one transaction, or of the difference of its texts if one would split a character. */
export function transactionChanges(before: Text, changes: ChangeSet, after: Text): Change[] {
    const out: Change[] = []
    let whole = true
    changes.iterChanges((from, to, fromB, toB, insert) => {
        if (splitsPair(before, from) || splitsPair(before, to) || splitsPair(after, fromB) || splitsPair(after, toB)) whole = false
        out.push({from, to, insert})
    })
    return whole ? out : diffTexts(before, after)
}
