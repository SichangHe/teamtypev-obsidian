// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChangeSet, Text} from "@codemirror/state"
import assert from "node:assert/strict"
import {deltas2specs, diffTexts, mergeInto, offset2pos, pos2offset, pos2offsetClamped, toEdits, toText, transactionChanges, Change} from "../src/text"

const doc = toText("你好😀世界\nabc\n")
// 😀 is 2 UTF-16 units but 1 protocol character.
assert.deepEqual(offset2pos(doc, 4), {line: 0, character: 3})
assert.equal(pos2offset(doc, {line: 0, character: 3}), 4)
assert.equal(pos2offset(doc, {line: 1, character: 3}), doc.line(2).to)
assert.throws(() => pos2offset(doc, {line: 0, character: 99}))
assert.equal(pos2offsetClamped(doc, {line: 0, character: 99}), doc.line(1).to)
assert.equal(pos2offsetClamped(doc, {line: 9, character: 0}), doc.length)

/** What the daemon makes of `changes`: one edit each, last first, positions in characters. */
function asDaemon(before: Text, changes: Change[]): string {
    let lines = before.toString()
    for (const {delta, after} of toEdits(before, changes)) {
        const {range, replacement} = delta
        const at = (p: {line: number; character: number}) => {
            const rows = lines.split("\n")
            const head = rows.slice(0, p.line).map((r) => Array.from(r).length + 1).reduce((a, b) => a + b, 0)
            return head + p.character
        }
        const chars = Array.from(lines)
        lines = [...chars.slice(0, at(range.start)), replacement, ...chars.slice(at(range.end))].join("")
        assert.equal(after.toString(), lines)
    }
    return lines
}

let seed = 1
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const PIECES = ["a", "b", "\n", "你", "😀", "😁", "🙀"]
const randomText = (n: number) => Array.from({length: random(n)}, () => PIECES[random(PIECES.length)]).join("")
for (let i = 0; i < 5000; i++) {
    const [a, b] = [toText(randomText(30)), toText(randomText(30))]
    assert.equal(asDaemon(a, diffTexts(a, b)), b.toString())
    // A transaction may replace anything, also half of a surrogate pair by another half.
    const [x, y] = [random(a.length + 1), random(a.length + 1)].sort((p, q) => p - q)
    const cs = ChangeSet.of([{from: x, to: y, insert: randomText(4)}, {from: a.length, insert: "z"}], a.length)
    const after = cs.apply(a)
    if (after.toString().isWellFormed()) assert.equal(asDaemon(a, transactionChanges(a, cs, after)), after.toString())
}
// Long texts are compared by lines, and each change is found.
for (let i = 0; i < 300; i++) {
    const lines = Array.from({length: 400}, () => randomText(12))
    const a = toText(lines.join("\n"))
    const b = toText(lines.flatMap((l) => (random(4) ? [l] : [[], [l + "你"], [randomText(9), l]][random(3)])).join("\n"))
    assert.equal(asDaemon(a, diffTexts(a, b)), b.toString())
}
const many = toText("a b\n".repeat(1000))
const all = Array.from({length: 1000}, (_, i) => ({from: i * 4, to: i * 4 + 1, insert: toText("你😀")}))
assert.equal(toEdits(many, all).length, 100)
assert.equal(asDaemon(many, all), "你😀 b\n".repeat(1000))
const half = ChangeSet.of({from: 1, to: 2, insert: "\ude01"}, 2)
assert.equal(asDaemon(toText("😀"), transactionChanges(toText("😀"), half, half.apply(toText("😀")))), "😁")

const merged = (current: string, bases: string[], written: string) => mergeInto(toText(current), bases.map(toText), toText(written)).apply(toText(current)).toString()
assert.equal(merged("甲乙 the rest of the note", ["甲乙 the rest of the note", "the rest of the note"], "the rest of the note 丙"), "甲乙 the rest of the note 丙")
// A canvas card that builds on what it wrote, `long x`, while someone else added `r`.
assert.equal(merged("T long x r", ["T long x r", "T", "T long x"], "T long x y"), "T long x r y")
// Every third line of a large note changed from an old copy; others' lines stay, once.
const rows = Array.from({length: 4000}, (_, i) => `line ${i} ${(i * 7919) % 10007} lorem ipsum`)
const theirs = rows.flatMap((l, i) => (i % 900 === 5 ? [l, `others ${i}`] : [l]))
const bullets = (ls: string[]) => ls.map((l, i) => (i % 3 ? l : `- ${l}`))
const start = Date.now()
const reformatted = merged(theirs.join("\n"), [theirs.join("\n"), ...Array.from({length: 20}, (_, i) => rows.map((l, j) => (j === i ? `${l}q` : l)).join("\n")), rows.join("\n")].map((t, i, all) => (i ? all[all.length - i] : t)), bullets(rows).join("\n"))
assert.equal(reformatted, bullets(rows).flatMap((l, i) => (i % 900 === 5 ? [l, `others ${i}`] : [l])).join("\n"))
console.log(`20 bases of ${Math.round(reformatted.length / 1000)} KB: ${Date.now() - start} ms`)
assert.equal(merged("new text", ["new text", "old"], "new texts"), "new texts")

const remote = [
    {range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}}, replacement: "x"},
    {range: {start: {line: 0, character: 3}, end: {line: 0, character: 3}}, replacement: "y"},
]
assert.equal(ChangeSet.of(deltas2specs(doc, remote), doc.length).apply(doc).toString(), "x好😀y世界\nabc\n")
console.log("ok")
