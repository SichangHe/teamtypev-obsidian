// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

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

/**
 * Bound the work of comparing two very different texts; the result is then coarser, never wrong.
 * No limit is a time: a slow computer must merge as a fast one does.
 */
const DIFF_LIMITS = {scanLimit: 1000}
/** From this length on, `diff` with these limits looks only for long common parts. */
const CRUDE_CHARS = 16 * DIFF_LIMITS.scanLimit
/** Longer parts are compared by lines first, which stays exact for many changes. */
const BY_LINES_CHARS = 1000
const LINE_DIFF_LIMITS = {scanLimit: 2000}
/** Later character codes are halves of surrogate pairs, on which `diff` may never end. */
const MAX_LINE_CODES = 0xd800
/** Differing text to compare in full while looking for the text that a program's text was made from. */
const MAX_COMPARED_CHARS = 1e6

interface Span {
    fromA: number
    toA: number
    fromB: number
    toB: number
}

/** Numbers each distinct line, so that lines compare quickly. Made for one merge, as it keeps every line. */
class LineIds {
    private readonly ids = new Map<string, number>()
    readonly lines: string[] = []

    of(text: Text): Uint32Array {
        const out = new Uint32Array(text.lines)
        let i = 0
        for (const line of text.iterLines()) {
            let id = this.ids.get(line)
            if (id === undefined) {
                id = this.lines.push(line) - 1
                this.ids.set(line, id)
            }
            out[i++] = id
        }
        return out
    }
}

/** For each line that `ids` has exactly once from `start` to `end`: its place + 1. */
function uniqueLines(ids: Uint32Array, start: number, end: number, n_ids: number): Int32Array {
    const at = new Int32Array(n_ids)
    for (let i = start; i < end; i++) at[ids[i]] = at[ids[i]] ? -1 : i + 1
    return at
}

/**
 * The ranges of lines between the lines that `a` and `b` both have exactly once, in the same order; those are
 * equal, as are the first and last lines. One range if little differs. Time is linear, except for a sort of the common lines.
 */
function unmatchedLines(a: Uint32Array, b: Uint32Array, lines: string[]): Span[] {
    let [start, endA, endB] = [0, a.length, b.length]
    while (start < endA && start < endB && a[start] === b[start]) start++
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) [endA, endB] = [endA - 1, endB - 1]
    if (start === endA && start === endB) return []
    const n_chars = (ids: Uint32Array, end: number) => ids.subarray(start, end).reduce((n, id) => n + lines[id].length + 1, 0)
    if (Math.min(n_chars(a, endA), n_chars(b, endB)) < BY_LINES_CHARS) return [{fromA: start, toA: endA, fromB: start, toB: endB}]
    // The longest run of common lines in the same order in both: `ends[n]`, a place in `a`, ends the best run of n + 1.
    const [ends, before] = [[] as number[], new Int32Array(endA - start)]
    const [inA, inB] = [uniqueLines(a, start, endA, lines.length), uniqueLines(b, start, endB, lines.length)]
    for (let i = start; i < endA; i++) {
        if (inA[a[i]] < 0 || inB[a[i]] <= 0) continue
        let [low, high] = [0, ends.length]
        while (low < high) {
            const mid = (low + high) >> 1
            if (inB[a[ends[mid]]] < inB[a[i]]) low = mid + 1
            else high = mid
        }
        before[i - start] = low ? ends[low - 1] : -1
        ends[low] = i
    }
    const out: Span[] = []
    let [toA, toB] = [endA, endB]
    for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i - start]) {
        const j = inB[a[i]] - 1
        if (i + 1 < toA || j + 1 < toB) out.push({fromA: i + 1, toA, fromB: j + 1, toB})
        ;[toA, toB] = [i, j]
    }
    if (start < toA || start < toB) out.push({fromA: start, toA, fromB: start, toB})
    return out.reverse()
}

const within = (outer: Span, inner: readonly Span[]) => inner.map((s) => ({fromA: outer.fromA + s.fromA, toA: outer.fromA + s.toA, fromB: outer.fromB + s.fromB, toB: outer.fromB + s.toB}))

/** The changed parts, by characters. */
function spans(a: Text, b: Text): readonly Span[] {
    const ids = new LineIds()
    const [idsA, idsB] = [ids.of(a), ids.of(b)]
    /** Lines at the end of the text have no line break after them, but one before them, which the other text may lack. */
    const chars = (text: Text, from: number, to: number) => {
        if (to < text.lines) return [text.line(from + 1).from, text.line(to + 1).from]
        return [from ? text.line(from).to : 0, text.length]
    }
    return unmatchedLines(idsA, idsB, ids.lines).flatMap((r) => {
        const [[fromA, toA], [fromB, toB]] = [chars(a, r.fromA, r.toA), chars(b, r.fromB, r.toB)]
        const s = {fromA, toA, fromB, toB}
        return within(s, spansByLines(a.sliceString(s.fromA, s.toA), b.sliceString(s.fromB, s.toB)))
    })
}

function spansByLines(a: string, b: string): readonly Span[] {
    if (Math.min(a.length, b.length) < BY_LINES_CHARS) return diff(a, b, DIFF_LIMITS)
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
    if (ids.size > MAX_LINE_CODES) return diff(a, b, DIFF_LIMITS)
    const compare = (fromA: number, toA: number, fromB: number, toB: number) => {
        const s = {fromA: x.starts[fromA], toA: x.starts[toA], fromB: y.starts[fromB], toB: y.starts[toB]}
        return within(s, diff(a.slice(s.fromA, s.toA), b.slice(s.fromB, s.toB), DIFF_LIMITS))
    }
    return diff(x.codes, y.codes, LINE_DIFF_LIMITS).flatMap(({fromA, toA, fromB, toB}) => {
        const isLong = Math.min(x.starts[toA] - x.starts[fromA], y.starts[toB] - y.starts[fromB]) > CRUDE_CHARS
        if (!isLong) return compare(fromA, toA, fromB, toB)
        // Too long to compare as one. A program that changes every line mostly keeps the words.
        const words = new LineIds()
        const wordsOf = (text: string, starts: number[], from: number, to: number) =>
            words.of(Text.of(Array.from({length: to - from}, (_, i) => text.slice(starts[from + i], starts[from + i + 1]).replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase())))
        const [wordsA, wordsB] = [wordsOf(a, x.starts, fromA, toA), wordsOf(b, y.starts, fromB, toB)]
        const pairs = (fromA: number, toA: number, fromB: number) => Array.from({length: toA - fromA}, (_, i) => compare(fromA + i, fromA + i + 1, fromB + i, fromB + i + 1)).flat()
        const out: Span[] = []
        let [doneA, doneB] = [fromA, fromB]
        for (const r of unmatchedLines(wordsA, wordsB, words.lines).map((r) => within({fromA, toA, fromB, toB}, [r])[0])) {
            out.push(...pairs(doneA, r.fromA, doneB))
            out.push(...compare(r.fromA, r.toA, r.fromB, r.toB))
            ;[doneA, doneB] = [r.toA, r.toB]
        }
        return [...out, ...pairs(doneA, toA, doneB)]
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
    for (const c of spans(before, after)) {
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

/** What deleting a character costs, compared with inserting one. A program's text: newer text that it lacks looks deleted. */
const DELETION_BY_PROGRAM = 2
/**
 * The same for a text that a daemon wrote. It lacks our newest words and has new ones of others. Those can share characters with ours,
 * which then seem to be there; so any deletion counts more than all that others can have added.
 */
export const DELETION_BY_DAEMON = 1e6
const cost = (n_deleted: number, n_inserted: number, deletion: number) => deletion * n_deleted + n_inserted
const surplusCost = (n: number, deletion: number) => (n > 0 ? cost(n, 0, deletion) : cost(0, -n, deletion))

/**
 * The least that the changes of `diffTexts` from a text to `written` can cost: in each unmatched part, the characters
 * that one has more of. Consecutive texts are mostly the same, so only what differs from the text asked about before is counted:
 * about 0.5 ms for 100 KB.
 */
class LeastCosts {
    private readonly ids = new LineIds()
    private readonly written: Uint32Array
    /** For each part of `written`: the lines last compared with it, and how many more of each character they have. */
    private readonly parts = new Map<string, {lines: Uint32Array; surplus: Map<number, number>; least: number; n_chars: number}>()

    constructor(written: Text, private readonly deletion: number) {
        this.written = this.ids.of(written)
    }

    of(text: Text): {least: number; n_chars: number} {
        const a = this.ids.of(text)
        const total = {least: 0, n_chars: 0}
        for (const {fromA, toA, fromB, toB} of unmatchedLines(a, this.written, this.ids.lines)) {
            const {least, n_chars} = this.part(a.subarray(fromA, toA), fromB, toB)
            total.least += least
            total.n_chars += n_chars
        }
        return total
    }

    private part(lines: Uint32Array, fromB: number, toB: number) {
        const key = `${fromB} ${toB}`
        let part = this.parts.get(key)
        const count = (ids: Uint32Array, by: 1 | -1, isWritten = false) => {
            const {surplus} = part!
            for (const id of ids) {
                const line = this.ids.lines[id] + "\n"
                part!.n_chars += isWritten ? line.length : by * line.length
                for (let i = 0; i < line.length; i++) {
                    const code = line.charCodeAt(i)
                    const n = surplus.get(code) ?? 0
                    part!.least += surplusCost(n + by, this.deletion) - surplusCost(n, this.deletion)
                    surplus.set(code, n + by)
                }
            }
        }
        if (!part) {
            part = {lines: new Uint32Array(), surplus: new Map(), least: 0, n_chars: 0}
            this.parts.set(key, part)
            count(this.written.subarray(fromB, toB), -1, true)
        }
        const old = part.lines
        let [start, end] = [0, 0]
        const shorter = Math.min(old.length, lines.length)
        while (start < shorter && old[start] === lines[start]) start++
        while (end < shorter - start && old[old.length - 1 - end] === lines[lines.length - 1 - end]) end++
        count(old.subarray(start, old.length - end), -1)
        count(lines.subarray(start, lines.length - end), 1)
        part.lines = lines
        return part
    }
}

/**
 * `written` was made from one of `bases` (at least one: the likeliest, then others, the latest last), which may be older than `current`. Returns the changes to
 * `current` that `written` makes to the base it is closest to, so newer text stays.
 *
 * Every base gets a quick estimate, and those that may be closest a full comparison, the most promising first.
 * For 551 bases of 80 KB and changes all over: up to 1 s on Linux and Apple Macs, 3.5 s on Intel Macs of GitHub.
 */
export function mergeInto(current: Text, bases: Text[], written: Text, deletion = DELETION_BY_PROGRAM): ChangeSet {
    const size = (changes: Change[]) => changes.reduce((n, c) => n + cost(c.to - c.from, c.insert.length, deletion), 0)
    let [base, own] = [bases[0], diffTexts(bases[0], written)]
    let best = {size: size(own), rank: 0}
    const leastCosts = new LeastCosts(written, deletion)
    const others = bases.slice(1).reverse().flatMap((other, i) => {
        // The difference in length alone costs that much.
        if (surplusCost(other.length - written.length, deletion) >= best.size) return []
        return [{other, rank: i + 1, ...leastCosts.of(other)}]
    })
    let n_chars_left = MAX_COMPARED_CHARS
    for (const {other, rank, least, n_chars} of others.sort((a, b) => a.least - b.least)) {
        if (least > best.size || n_chars_left < 0) break
        if (least === best.size && rank > best.rank) continue
        n_chars_left -= n_chars
        const changes = diffTexts(other, written)
        const found = {size: size(changes), rank}
        if (found.size < best.size || (found.size === best.size && rank < best.rank)) [base, own, best] = [other, changes, found]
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
