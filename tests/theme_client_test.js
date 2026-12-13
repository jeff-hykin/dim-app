// deno test tests/theme_client_test.js
import { assert, assertEquals } from "jsr:@std/assert@1"

// a page at /apps/my-app/ on Desktop's origin, not framed: localStorage, a bare document, and Desktop's themes API
const storage = new Map([["portal.theme", "research"]])
const root = { dataset: {} }
const VARS = {
    portal: { "--dimos-desktop--primary--bg--page": "#05070d", "--dimos-desktop--mode--dark": "1" },
    research: { "--dimos-desktop--primary--bg--page": "#fafafa", "--dimos-desktop--mode--dark": "0" },
    green: { "--dimos-desktop--primary--bg--page": "#003300", "--dimos-desktop--mode--dark": "1" },
}
const asked = []
const deviceDefault = "green"
// Desktop's GET /gateways/desktop/ui/theme/events: each EventSource the page opens, and what Desktop says on them
const sources = []
class FakeEventSource {
    constructor(url) {
        this.url = String(url)
        this.listeners = []
        sources.push(this)
    }
    addEventListener(type, listener) {
        if (type === "message") {
            this.listeners.push(listener)
        }
    }
    close() {
        sources.splice(sources.indexOf(this), 1)
    }
}
Object.assign(globalThis, {
    EventSource: FakeEventSource,
    document: {
        documentElement: root,
        head: {
            children: [],
            get lastElementChild() {
                return this.children.at(-1) ?? null
            },
            append(node) {
                this.children = [...this.children.filter((child) => child !== node), node]
                node.remove = () => (this.children = this.children.filter((child) => child !== node))
            },
        },
        getElementById: (id) => document.head.children.find((node) => node.id === id) ?? null,
        createElement: () => ({}),
        querySelectorAll: () => [],
    },
    getComputedStyle: () => ({
        colorScheme: "dark",
        getPropertyValue: () => "",
        [Symbol.iterator]: [][Symbol.iterator],
    }),
    fetch: (url) => {
        const path = new URL(url, "http://127.0.0.1:5555").pathname
        asked.push(path)
        if (path === "/gateways/desktop/themes") {
            return Promise.resolve(Response.json({ default: deviceDefault, themes: [] }))
        }
        const id = path.match(/^\/gateways\/desktop\/themes\/([a-z0-9-]+)\/vars$/)?.[1]
        return Promise.resolve(
            VARS[id]
                ? Response.json({
                    id,
                    name: id[0].toUpperCase() + id.slice(1),
                    dark: VARS[id]["--dimos-desktop--mode--dark"] === "1",
                    vars: VARS[id],
                })
                : new Response(null, { status: 404 }),
        )
    },
})
Object.defineProperty(globalThis, "localStorage", {
    value: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key),
    },
    configurable: true,
})
Object.defineProperty(globalThis, "location", {
    value: new URL("http://127.0.0.1:5555/apps/my-app/"),
    configurable: true,
})

const client = await import("../source/theme_client.js")
const { DEFAULT_KEY, LEGACY_KEY, THEME_KEY, onTheme } = client

// the themes onTheme delivers, and a promise for the next one
const seen = []
let wake = () => {}
const nextTheme = () => new Promise((resolve) => (wake = resolve))
const saves = (key, value) => {
    storage.set(key, value)
    dispatchEvent(Object.assign(new Event("storage"), { key }))
}
const desktopSays = (data) =>
    sources.forEach((source) => source.listeners.forEach((listener) => listener({ data: JSON.stringify(data) })))

Deno.test("onTheme: fires on load with the old per-device pick adopted, as data", async () => {
    const first = nextTheme()
    onTheme((theme) => {
        seen.push(theme)
        wake(theme)
    })
    const theme = await first
    assertEquals([theme.id, theme.name, theme.dark], ["research", "Research", false])
    assertEquals(theme.values["--dimos-desktop--primary--bg--page"].css, "#fafafa")
    assertEquals(theme.values["--dimos-desktop--primary--bg--page"].rgba, [250 / 255, 250 / 255, 250 / 255, 1])
    assert(theme.css.includes("--dimos-desktop--primary--bg--page: #fafafa;"))
    assertEquals([storage.get(THEME_KEY), root.dataset.skin], ["research", "research"])
    // a page outside the shell asks the device for its default once, and caches it for the first paint
    assert(asked.includes("/gateways/desktop/themes"))
    assertEquals(storage.get(DEFAULT_KEY), "green")
})

Deno.test("onTheme: fires on a storage event (another tab picked a theme)", async () => {
    const next = nextTheme()
    saves(THEME_KEY, "green")
    assertEquals((await next).id, "green")
    assertEquals([root.dataset.skin, storage.get(LEGACY_KEY)], ["green", "green"])
})

Deno.test("onTheme: no pick follows the device's default; the old key is never read again", async () => {
    const next = nextTheme()
    storage.set(LEGACY_KEY, "research")
    storage.delete(THEME_KEY)
    saves(DEFAULT_KEY, "portal")
    assertEquals((await next).id, "portal")
})

Deno.test("onTheme: follows Desktop's theme-preview event (GET ui/events), with the tweaker's preview on top", async () => {
    assertEquals(sources.map((source) => source.url), ["http://127.0.0.1:5555/gateways/desktop/ui/events"])
    let next = nextTheme()
    saves(THEME_KEY, "green")
    assertEquals((await next).id, "green")
    next = nextTheme()
    desktopSays({ type: "theme-preview", css: "html:root {\n    --dimos-desktop--primary--bg--page: #ff0000;\n}\n" })
    const previewed = await next
    assertEquals([previewed.id, previewed.values["--dimos-desktop--primary--bg--page"].css], ["green", "#ff0000"])
    next = nextTheme()
    desktopSays({ type: "theme-preview", css: null })
    assertEquals((await next).values["--dimos-desktop--primary--bg--page"].css, "#003300")
    // a window message is nothing to it
    const before = seen.length
    dispatchEvent(
        Object.assign(new Event("message"), { data: { type: "dimos-theme", id: "portal" }, source: globalThis }),
    )
    assertEquals([seen.length, client.themeState().id], [before, "green"])
})

Deno.test("the old per-device key becomes this browser's pick once; phosphor is hackerman; a bad id is none", () => {
    const memory = (entries) => {
        const map = new Map(Object.entries(entries))
        return {
            map,
            getItem: (k) => map.get(k) ?? null,
            setItem: (k, v) => map.set(k, v),
            removeItem: (k) => map.delete(k),
        }
    }
    const store = memory({ [LEGACY_KEY]: "retro" })
    assertEquals(client.chosenTheme(store), "retro")
    store.map.delete(THEME_KEY)
    assertEquals(client.chosenTheme(store), null)
    assertEquals(client.themeInEffect(store), "portal")
    assertEquals(client.chosenTheme(memory({ [LEGACY_KEY]: "phosphor" })), "hackerman")
    assertEquals(client.chosenTheme(memory({ [LEGACY_KEY]: "<bad>" })), null)
})

Deno.test("a preview's CSS carries its variables and the color-scheme, and reads back", () => {
    const css = client.previewCss({
        "--dimos-desktop--mode--dark": "0",
        "--dimos-desktop--a": "#fafafa",
        "--other": "x",
    })
    assert(css.includes("color-scheme: light;") && !css.includes("--other"))
    assertEquals(client.varsOfCss(css), { "--dimos-desktop--mode--dark": "0", "--dimos-desktop--a": "#fafafa" })
})

Deno.test("themeOf: calculations are worked out, and a preview's mode wins", () => {
    const theme = client.themeOf(
        {
            id: "mine",
            name: "Mine",
            dark: true,
            vars: {
                "--dimos-desktop--a": "#ff0000",
                "--dimos-desktop--b": "color-mix(in srgb, var(--dimos-desktop--a) 50%, #0000ff)",
            },
        },
        { "--dimos-desktop--mode--dark": "0" },
    )
    assertEquals([theme.dark, theme.values["--dimos-desktop--b"].css], [false, "#800080"])
})
