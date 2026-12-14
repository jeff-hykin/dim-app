// A hardware module's 3D model: its default USD and every file the USD names (meshes, textures), from the dimos gateway.
//
//     import { hardwareModel } from "./dim-app/source/hardware.js"
//     const { usd, files } = await hardwareModel("unitree-go2")  // files: { "files/meshes/base.stl": Uint8Array, ... }
//
// The module is its catalog name (GET /gateways/dimos/catalog/modules lists them; only ones whose `traits` include
// "hardware" have a model, any other answers 404). The USD names its files `@files/<path>@`, and a text USD among them
// names more relative to itself (`@materials.usda@` beside `files/mesh.usda`), so files are asked for in rounds, one
// batch call each, until nothing new is named; each comes back as bytes. A name the gateway doesn't have is left out
// (the USD may name optional files). A binary USD (.usd/.usdc crate) is returned but not read for further names.
//
// The app's dimos.yaml has to declare both calls:
//
//     uses:
//         "@dimos-gateway":
//             - GET /catalog/modules/{name}/base_usd
//             - GET /catalog/modules/{name}/hardware_files
//
// A Deno backend has no page URL, so it passes Desktop's: `hardwareModel(name, { origin: dimContext().desktopUrl })`.

import { desktopBase } from "./gateway_base.js"

/** `path` with its `.` and `..` parts applied ("files/a/../b.usda" -> "files/b.usda"); null when it climbs out. */
function normalized(path) {
    const parts = []
    for (const part of path.split("/")) {
        if (part === "..") {
            if (parts.length === 0) {
                return null
            }
            parts.pop()
        } else if (part !== "." && part !== "") {
            parts.push(part)
        }
    }
    return parts.join("/")
}

/**
 * The files a USD's text names under `filesDir`, each once, in order: as `@files/<path>@` in the root USD, and relative
 * to `from` (the naming file's own name, e.g. "files/mesh.usda") in one the root names.
 */
export function namedFiles(usd, filesDir, from = null) {
    const names = []
    const folder = from ? from.slice(0, from.lastIndexOf("/") + 1) : ""
    for (const [, asset] of String(usd).matchAll(/@([^@\s]+)@/g)) {
        if (/^[a-z]+:/i.test(asset) || asset.startsWith("/")) {
            continue // a URL or an absolute path: not one of the module's files
        }
        const path = asset.startsWith(`${filesDir}/`) ? normalized(asset) : from ? normalized(folder + asset) : null
        if (path && path.startsWith(`${filesDir}/`) && !names.includes(path)) {
            names.push(path)
        }
    }
    return names
}

/** Bytes of a base64 string. */
function fromBase64(text) {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.charCodeAt(index)
    }
    return bytes
}

async function getJson(fetchImpl, url) {
    const response = await fetchImpl(url.href)
    if (!response.ok) {
        const text = await response.text().catch(() => "")
        let why = text
        try {
            why = JSON.parse(text).error ?? text
        } catch {
            // not the gateway's JSON error: its text as it is
        }
        throw new Error(`[dim-app] ${url.pathname}: ${response.status} ${why}`.trim())
    }
    return await response.json()
}

/**
 * Hardware module `name`'s default USD (its text) and the files it names, by the names it gives them.
 * @param {string} name the module's catalog name
 * @param {{ origin?: string, href?: string, fetch?: typeof fetch }} [options] `origin`: Desktop's base URL (default:
 *   the one `href`, this page's URL, is under)
 * @returns {Promise<{ usd: string, filesDir: string, files: Record<string, Uint8Array> }>}
 */
export async function hardwareModel(name, { origin, href, fetch: fetchImpl = globalThis.fetch } = {}) {
    const desktop = desktopBase(origin, "hardwareModel", href)
    const module = encodeURIComponent(name)
    const { usd, filesDir } = await getJson(
        fetchImpl,
        new URL(`gateways/dimos/catalog/modules/${module}/base_usd`, desktop),
    )
    const files = {}
    const asked = new Set()
    let wanted = namedFiles(usd, filesDir)
    while (wanted.length > 0) {
        const url = new URL(`gateways/dimos/catalog/modules/${module}/hardware_files`, desktop)
        for (const path of wanted) {
            asked.add(path)
            url.searchParams.append("path", path)
        }
        const answer = await getJson(fetchImpl, url)
        const next = []
        for (const [path, data] of Object.entries(answer.files ?? {})) {
            if (typeof data !== "string") {
                continue
            }
            files[path] = fromBase64(data)
            if (path.endsWith(".usda")) {
                const named = namedFiles(new TextDecoder().decode(files[path]), filesDir, path)
                next.push(...named.filter((name) => !asked.has(name) && !next.includes(name)))
            }
        }
        wanted = next
    }
    return { usd, filesDir, files }
}
