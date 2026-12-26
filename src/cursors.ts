// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {StateEffect, StateField} from "@codemirror/state"
import {Decoration, DecorationSet, EditorView, WidgetType} from "@codemirror/view"

export interface RemoteCursor {
    userid: string
    name: string
    /** CodeMirror offsets; `anchor` is the fixed end. */
    ranges: {anchor: number; head: number}[]
}

export const setRemoteCursor = StateEffect.define<RemoteCursor>()
/** Removes all of them, when the connection that brings updates is gone. */
export const clearRemoteCursors = StateEffect.define<null>()

const hue = (userid: string) => Array.from(userid).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

class Caret extends WidgetType {
    constructor(
        readonly name: string,
        readonly color: string,
    ) {
        super()
    }
    eq(o: Caret) {
        return o.name === this.name && o.color === this.color
    }
    toDOM() {
        const el = document.createElement("span")
        el.className = "teamtypev-caret"
        el.style.borderColor = this.color
        const label = el.appendChild(document.createElement("span"))
        label.className = "teamtypev-caret-label"
        label.style.background = this.color
        label.textContent = this.name
        return el
    }
}

const decorate = (c: RemoteCursor, len: number): [number, ReturnType<Decoration["range"]>][] => {
    const color = `hsl(${hue(c.userid)} 70% 45%)`
    return c.ranges.flatMap(({anchor, head}) => {
        const [a, h] = [Math.min(anchor, len), Math.min(head, len)]
        const out: [number, ReturnType<Decoration["range"]>][] = [
            [h, Decoration.widget({widget: new Caret(c.name, color), side: 1}).range(h)],
        ]
        if (a !== h) {
            const [from, to] = [Math.min(a, h), Math.max(a, h)]
            out.push([from, Decoration.mark({attributes: {style: `background: hsl(${hue(c.userid)} 70% 45% / 0.25)`}}).range(from, to)])
        }
        return out
    })
}

/** Remote cursors by `userid`; offsets are mapped through local edits. */
export const remoteCursors = StateField.define<{cursors: Map<string, RemoteCursor>; deco: DecorationSet}>({
    create: () => ({cursors: new Map(), deco: Decoration.none}),
    update(value, tr) {
        let cursors = value.cursors
        if (tr.docChanged) {
            cursors = new Map(
                [...cursors].map(([id, c]) => [
                    id,
                    {
                        ...c,
                        ranges: c.ranges.map((r) => ({anchor: tr.changes.mapPos(r.anchor), head: tr.changes.mapPos(r.head)})),
                    },
                ]),
            )
        }
        let changed = tr.docChanged
        for (const e of tr.effects) {
            if (e.is(setRemoteCursor)) {
                cursors = new Map(cursors).set(e.value.userid, e.value)
                changed = true
            } else if (e.is(clearRemoteCursors)) {
                cursors = new Map()
                changed = true
            }
        }
        if (!changed) return value
        const decos = [...cursors.values()].flatMap((c) => decorate(c, tr.newDoc.length))
        return {cursors, deco: Decoration.set(decos.map(([, d]) => d), true)}
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
})
