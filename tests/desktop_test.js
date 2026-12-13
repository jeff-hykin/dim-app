// deno test desktop_test.js
import { assertEquals } from "jsr:@std/assert@1"
import { appInstalled, openApp, underDesktop } from "../source/desktop.js"

const APPS = { apps: [{ name: "dim-controller", title: "Controller", url: "/apps/dim-controller/" }] }

/** Runs `body` as a page at `href`, with fetch / open faked (`windows`: whether Desktop has a window to open in); returns what they saw. */
async function asPage(href, { windows = true } = {}, body) {
    const seen = { fetches: [], opened: [] }
    const real = { fetch: globalThis.fetch, open: globalThis.open }
    Object.defineProperty(globalThis, "location", { value: new URL(href), configurable: true })
    globalThis.fetch = (url, init) => {
        const method = init?.method ?? "GET"
        seen.fetches.push([String(url), method, init?.body ? JSON.parse(init.body) : null])
        if (method === "POST") {
            return Promise.resolve(
                windows ? new Response(JSON.stringify({ ok: true })) : new Response("no window", { status: 409 }),
            )
        }
        return Promise.resolve(new Response(JSON.stringify(APPS)))
    }
    globalThis.open = (url) => seen.opened.push(url)
    try {
        await body()
    } finally {
        globalThis.fetch = real.fetch
        globalThis.open = real.open
        delete globalThis.location
    }
    return seen
}

Deno.test("outside Desktop nothing is installed or opened", async () => {
    assertEquals(underDesktop(), false)
    assertEquals(await appInstalled("launcher"), false)
    assertEquals(await openApp("launcher"), false)
})

Deno.test("appInstalled: built-ins always, apps by name or title", async () => {
    await asPage("http://127.0.0.1:7341/apps/dim-map-builder/", {}, async () => {
        assertEquals(await appInstalled("launcher"), true)
        assertEquals(await appInstalled("dim-controller", { fresh: true }), true)
        assertEquals(await appInstalled("controller"), true)
        assertEquals(await appInstalled("dim-go2-dash"), false)
    })
})

Deno.test("openApp asks Desktop (POST ui/apps/{pkg}/open) with the install name; the Launcher gets its filters in its link", async () => {
    const seen = await asPage("http://127.0.0.1:7341/apps/dim-controller/", {}, async () => {
        assertEquals(await openApp("Controller", { path: "#record" }), true)
        assertEquals(
            await openApp("launcher", { query: "go2 nav", robot: "go2", stream: "cmd_vel", selected: "unitree-go2" }),
            true,
        )
        assertEquals(await openApp("launcher"), true)
        assertEquals(await openApp("dim-nope", {}), false)
    })
    assertEquals(seen.fetches.filter(([, method]) => method === "POST").map(([url, , body]) => [url, body]), [
        ["http://127.0.0.1:7341/gateways/desktop/ui/apps/dim-controller/open", { path: "#record" }],
        ["http://127.0.0.1:7341/gateways/desktop/ui/apps/launcher/open", {
            path: "?q=go2+nav&robot=go2&needs=cmd_vel&blueprint=unitree-go2",
        }],
        ["http://127.0.0.1:7341/gateways/desktop/ui/apps/launcher/open", {}],
    ])
    assertEquals(seen.opened, [])
})

Deno.test("openApp with no Desktop window open opens /?app=<id> in a new tab", async () => {
    const seen = await asPage("http://127.0.0.1:7341/apps/dim-controller/", { windows: false }, async () => {
        assertEquals(await openApp("appstore"), true)
    })
    assertEquals(seen.opened, ["http://127.0.0.1:7341/?app=appstore"])
})
