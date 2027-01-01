// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: UPL-1.0

/** To run in the page: notes in `window.__record` what the plugin `session` sends, gets, reads from the disk and writes to it. */
exports.record = (session) => `(()=>{
    const s = ${session}
    window.__record = []
    const note = (x) => window.__record.push({t: Math.round(performance.now()), ...JSON.parse(JSON.stringify(x))})
    const texts = (doc) => doc && {live: !!doc.live, text: doc.text.toString(), base: doc.base.toString(), disk: doc.disk.toString(), n_unanswered: doc.unanswered.length}
    const wrap = (o, name, f) => {
        const old = o[name]
        if (old) o[name] = function (...args) { return f.call(this, old.bind(this), ...args) }
    }
    const rpc = Object.getPrototypeOf(s.rpc)
    wrap(rpc, "request", function (old, method, params) {
        const answer = old(method, params)
        note({sent: method, params, pid: this.proc.pid})
        answer.then((x) => note({answered: method, n: params.n, x}), (e) => note({failed: method, n: params.n, e: e.message}))
        return answer
    })
    const own = Object.getPrototypeOf(s)
    wrap(own, "onNotification", function (old, rpc, method, params) {
        if (method === "edit") note({got: params, sent: [...this.docs.values()][0]?.live?.sent})
        return old(rpc, method, params)
    })
    wrap(own, "mergeDisk", (old, doc, read) => {
        note({merging: read.toString(), ...texts(doc)})
        const out = old(doc, read)
        note({merged: doc.text.toString(), base: doc.base.toString()})
        return out
    })
    wrap(own, "runSave", async (old, doc) => {
        note({saving: texts(doc)})
        const isDone = await old(doc)
        note({isDone, ...texts(doc)})
        return isDone
    })
    wrap(own, "onLost", (old, rpc) => {
        note({ended: rpc.proc.pid})
        return old(rpc)
    })
    wrap(s.host, "writeDisk", async (old, path, text) => {
        note({writing: text})
        await old(path, text)
        note({wrote: text.length})
    })
    wrap(s.host, "changeDisk", (old, path, change) => old(path, (disk) => {
        const text = change(disk)
        note({writing: text, over: disk})
        return text
    }))
})()`
