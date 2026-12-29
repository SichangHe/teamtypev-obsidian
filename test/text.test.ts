// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

import {ChangeSet, Text} from "@codemirror/state"
import assert from "node:assert/strict"
import {readFileSync} from "fs"
import {deltas2specs, DELETION_BY_DAEMON, diffTexts, mergeInto, offset2pos, pos2offset, pos2offsetClamped, toEdits, toText, transactionChanges, wellFormed, Change} from "../src/text"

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

// Merging must not depend on the speed of the computer: here an hour passes each time it looks at the clock.
const realNow = Date.now
let now = realNow()
Date.now = () => (now += 3600000)
const merged = (current: string, bases: string[], written: string) => mergeInto(toText(current), bases.map(toText), toText(written)).apply(toText(current)).toString()
assert.equal(merged("甲乙 the rest of the note", ["甲乙 the rest of the note", "the rest of the note"], "the rest of the note 丙"), "甲乙 the rest of the note 丙")
// A canvas card that builds on what it wrote, `long x`, while someone else added `r`.
assert.equal(merged("T long x r", ["T long x r", "T", "T long x"], "T long x y"), "T long x r y")
// Every third line of a large note changed from an old copy; others' lines stay, once.
const rows = Array.from({length: 4000}, (_, i) => `line ${i} ${(i * 7919) % 10007} lorem ipsum`)
const theirs = rows.flatMap((l, i) => (i % 900 === 5 ? [l, `others ${i}`] : [l]))
const bullets = (ls: string[]) => ls.map((l, i) => (i % 3 ? l : `- ${l}`))
const start = performance.now()
const reformatted = merged(theirs.join("\n"), [theirs.join("\n"), ...Array.from({length: 20}, (_, i) => rows.map((l, j) => (j === i ? `${l}q` : l)).join("\n")), rows.join("\n")].map((t, i, all) => (i ? all[all.length - i] : t)), bullets(rows).join("\n"))
assert.equal(reformatted, bullets(rows).flatMap((l, i) => (i % 900 === 5 ? [l, `others ${i}`] : [l])).join("\n"))
console.log(`20 bases of ${Math.round(reformatted.length / 1000)} KB: ${Math.round(performance.now() - start)} ms`)
assert.equal(merged("new text", ["new text", "old"], "new texts"), "new texts")
// Others type and delete in one line while a program changes the whole note, in several ways, from the oldest text.
const OTHERS_LINE = 1000
const bulletAll = (l: string) => (l ? `- ${l}` : l)
const ways: [string, string[], (line: string, i: number) => string][] = [
    ["a third of the lines", rows.slice(0, 3000), (l, i) => (i % 3 || i === OTHERS_LINE ? l : `- ${l}`)],
    ["every line", rows.slice(0, 3000), bulletAll],
    ["every line, but not the blank ones between", rows.slice(0, 3000).flatMap((l) => [l, ""]), bulletAll],
    ["one line more", rows.slice(0, 3000), (l, i) => (i === 2999 ? `${l}\nend` : l)],
]
for (const [name, old, way] of ways) {
    const texts = [toText(old.join("\n"))]
    for (let i = 0; i < 550; i++) {
        const last = texts.at(-1)!
        const {from} = last.line(OTHERS_LINE + 1)
        texts.push(i % 11 === 10 ? last.replace(from + 3, from + 4, Text.empty) : last.replace(from, from, toText(i % 50 ? "x" : "x\n")))
    }
    const current = texts.at(-1)!
    const written = old.map(way)
    const start = performance.now()
    const result = mergeInto(current, [current, ...texts], toText(written.join("\n"))).apply(current).toString()
    console.log(`551 bases of ${Math.round(texts[0].length / 1000)} KB, ${name}: ${Math.round(performance.now() - start)} ms`)
    const before = written.slice(0, OTHERS_LINE).join("\n") + "\n"
    const after = "\n" + written.slice(OTHERS_LINE + 1).join("\n")
    assert.ok(result.startsWith(before) && result.endsWith(after), name)
    const theirs = current.toString().split("\n").slice(OTHERS_LINE, current.lines - old.length + OTHERS_LINE + 1).join("\n")
    assert.equal(result.slice(before.length, -after.length).replace("- ", ""), theirs, name)
}
// A program changes every line and adds one, while others add a line elsewhere: then theirs and the program's text have as many lines.
for (const at of [0, 200, 351, 699]) {
    const base = rows.slice(0, 700)
    const theirs = [...base.slice(0, 350), "- OTHERS", ...base.slice(350)]
    for (const way of [bulletAll, (l: string) => `${l} #tag`]) {
        const written = [...base.slice(0, at).map(way), "end", ...base.slice(at).map(way)]
        const lines = merged(theirs.join("\n"), [theirs.join("\n"), base.join("\n")], written.join("\n")).split("\n")
        // With other words in each line, theirs may move, even into a line.
        if (way === bulletAll) assert.deepEqual(lines.filter((l) => l !== "- OTHERS"), written)
        assert.equal(lines.join("\n").split("- OTHERS").length, 2)
    }
}
// A line that both have once, here the blank one, may have moved.
const tasks = "Heading\n\ntask number 0 to be done\ntask number 1 to be done\ntask number 2 to be done"
const tasksOfOthers = tasks.replace("number 1 ", "number 1 OTHERS ")
assert.match(merged(tasksOfOthers, [tasksOfOthers, tasks], "- Heading\n- task number 0 to be done\n- task number 1 to be done\n- task number 2 to be done\n"), /1 OTHERS /)
// The base that is used is the one closest to what was written, whatever changed.
for (let i = 0; i < 600; i++) {
    const edited = (t: Text) => {
        const from = random(t.length + 1)
        return toText(wellFormed(t.replace(from, Math.min(t.length, from + random(4) * random(8)), toText(randomText(8))).toString()))
    }
    const texts = [toText(Array.from({length: 2 + random(i % 3 ? 10 : 150)}, () => randomText(20)).join("\n"))]
    for (let j = random(12); j >= 0; j--) texts.push(edited(texts.at(-1)!))
    const current = texts.at(-1)!
    let written = texts[random(texts.length)]
    if (random(2)) written = toText(written.toString().split("\n").filter(() => random(9)).map((l) => (random(3) ? `- ${l}` : l)).join("\n") + "\n")
    for (let j = random(4); j > 0; j--) written = edited(written)
    const size = (base: Text) => diffTexts(base, written).reduce((n, c) => n + 2 * (c.to - c.from) + c.insert.length, 0)
    const closest = [current, ...[...texts].reverse()].reduce((a, b) => (size(b) < size(a) ? b : a))
    assert.equal(mergeInto(current, [current, ...texts], written).apply(current).toString(), mergeInto(current, [closest], written).apply(current).toString())
}
// Others add lines to small and larger notes; a program changes other lines of any earlier text.
for (let i = 0; i < 400; i++) {
    const texts = [toText(Array.from({length: 3 + random(i % 4 ? 12 : 300)}, (_, j) => (random(4) ? `p${j} ${randomText(6).replace(/\n/g, "")}` : "")).join("\n"))]
    const n_added = 1 + random(12)
    for (let j = 0; j < n_added; j++) {
        const last = texts.at(-1)!
        const {to} = last.line(1 + random(last.lines))
        texts.push(last.replace(to, to, toText(`\nothers' line ${"#".repeat(3 + random(9))} ${j}.`)))
    }
    const from = random(texts.length)
    const written = texts[from].toString().split("\n").map((l) => (l.startsWith("p") && !random(3) ? `- ${l}` : l)).join("\n")
    const result = merged(texts.at(-1)!.toString(), texts.map(String), written).split("\n")
    const theirs = (ls: string[]) => ls.filter((l) => l.startsWith("others'")).sort()
    assert.deepEqual(theirs(result), theirs(texts.at(-1)!.toString().split("\n")))
    assert.deepEqual(result.filter((l) => /^(- )?p/.test(l)), written.split("\n").filter((l) => /^(- )?p/.test(l)))
}
// A daemon that ends writes one of our texts with others' new words, which are much like ours: every word stays whole, once.
for (let i = 0; i < 1000; i++) {
    let n = random(3000)
    const lines = ["头", "中", "尾"]
    const ownLine = random(3)
    const texts = [toText(lines.join("\n"))]
    const own: string[] = []
    for (let j = 1 + random(60); j > 0; j--) {
        own.push(`甲${n++}；`)
        lines[ownLine] += own.at(-1)
        // Others' words that both have.
        if (!random(6)) lines[random(3)] += `乙${n++}；`
        texts.push(toText(lines.join("\n")))
    }
    const from = random(texts.length)
    const written = texts[from].toString().split("\n")
    const others = Array.from({length: random(40)}, () => `乙${n++}；`)
    // Each others' word is at the end of a line or in the middle.
    for (const word of others) {
        const line = random(3)
        const at = random(3) ? written[line].length : written[line].indexOf("；") + 1 || written[line].length
        written[line] = written[line].slice(0, at) + word + written[line].slice(at)
    }
    const current = texts.at(-1)!
    const result = mergeInto(current, texts, toText(written.join("\n")), DELETION_BY_DAEMON).apply(current).toString()
    const words = (text: string) => text.match(/[甲乙][0-9]+；|[^；\n]/g)!.sort()
    assert.deepEqual(words(result), [...words(current.toString()), ...others].sort())
}
// Recorded as four of our words were deleted, 甲1440 to 甲1444.
const recorded = JSON.parse(readFileSync(new URL("daemon-ended.json", import.meta.url), "utf8")) as {text: string; read: string}
const typed = recorded.text.match(/甲\d+；/g)!
const typedTexts = typed.map((_, i) => toText(typed.slice(i).reduceRight((t, word) => t.replace(word, ""), recorded.text)))
const recovered = mergeInto(toText(recorded.text), typedTexts, toText(recorded.read), DELETION_BY_DAEMON).apply(toText(recorded.text)).toString()
for (const word of new Set([...typed, ...recorded.read.match(/乙\d+；/g)!])) assert.equal(recovered.split(word).length, 2, word)
Date.now = realNow

const remote = [
    {range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}}, replacement: "x"},
    {range: {start: {line: 0, character: 3}, end: {line: 0, character: 3}}, replacement: "y"},
]
assert.equal(ChangeSet.of(deltas2specs(doc, remote), doc.length).apply(doc).toString(), "x好😀y世界\nabc\n")
console.log("ok")
