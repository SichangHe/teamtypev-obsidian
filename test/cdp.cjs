// SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drives a running Obsidian window over the DevTools protocol.
const WebSocket = require("ws")

async function connect(port) {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    const ws = new WebSocket(pages.find((p) => p.type === "page" && p.url.startsWith("app://")).webSocketDebuggerUrl)
    await new Promise((resolve, reject) => ws.on("open", resolve).on("error", reject))
    let id = 0
    const pending = new Map()
    ws.on("message", (m) => {
        const msg = JSON.parse(m)
        pending.get(msg.id)?.(msg)
        pending.delete(msg.id)
    })
    const send = async (method, params) => {
        const mine = ++id
        const done = new Promise((r) => pending.set(mine, r))
        ws.send(JSON.stringify({id: mine, method, params}))
        const {result, error} = await done
        if (error) throw new Error(error.message)
        return result
    }
    return {
        send,
        async eval(expression) {
            const result = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true})
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
            return result.result.value
        },
    }
}
module.exports = {connect}
