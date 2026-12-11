// deno test -A tests/vendor_test.js
import { assert, assertEquals } from "jsr:@std/assert@1"

const vendor = new URL("../tools/vendor.js", import.meta.url).pathname
const run = async (folder, ...extra) => {
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--no-lock", vendor, folder, ...extra],
        stdout: "piped",
        stderr: "piped",
    }).output()
    assertEquals(code, 0, new TextDecoder().decode(stderr))
    return new TextDecoder().decode(stdout)
}
const exists = (path) => Deno.stat(path).then(() => true, () => false)

Deno.test("vendor.js: mod.js brings every source file it re-exports, in source/", async () => {
    const folder = await Deno.makeTempDir()
    try {
        await Deno.writeTextFile(`${folder}/mod.js`, "")
        await run(folder)
        const mod = await Deno.readTextFile(`${folder}/mod.js`)
        assert(mod.includes('from "./source/dim_app.js"'))
        for (
            const file of [
                "dim_app.js",
                "zenoh.js",
                "topic.js",
                "theme.js",
                "theme_client.js",
                "theme_resolve.js",
                "frontend.js",
                "ui.js",
                "binary.js",
            ]
        ) {
            assert(await exists(`${folder}/source/${file}`), file)
        }
        assert(!(await exists(`${folder}/source/zenoh.d.ts`)), "no .d.ts unless the app keeps types")
    } finally {
        await Deno.remove(folder, { recursive: true })
    }
})

Deno.test("vendor.js: a pre-0.18 flat folder moves into source/ (with fonts); an app's own file stays", async () => {
    const folder = await Deno.makeTempDir()
    try {
        for (const file of ["zenoh.js", "zenoh.d.ts", "theme.css", "my_own.js"]) {
            await Deno.writeTextFile(`${folder}/${file}`, "old")
        }
        await Deno.mkdir(`${folder}/fonts`)
        await run(folder)
        for (const file of ["zenoh.js", "zenoh.d.ts", "topic.js", "topic.d.ts", "theme.css"]) {
            assert(await exists(`${folder}/source/${file}`), file)
        }
        assert((await Array.fromAsync(Deno.readDir(`${folder}/source/fonts`))).length > 0, "theme.css's fonts")
        assert(!(await exists(`${folder}/zenoh.js`)) && !(await exists(`${folder}/fonts`)))
        assertEquals(await Deno.readTextFile(`${folder}/my_own.js`), "old")
    } finally {
        await Deno.remove(folder, { recursive: true })
    }
})

Deno.test("vendor.js: the import examples in a file's comments aren't fetched", async () => {
    const folder = await Deno.makeTempDir()
    try {
        await Deno.mkdir(`${folder}/source`)
        await Deno.writeTextFile(`${folder}/source/dim_app.js`, "")
        const out = await run(folder)
        assert(
            await exists(`${folder}/source/vendor/zenoh-gateway/zenoh_gateway.js`),
            "a real dynamic import still comes along",
        )
        assert(await exists(`${folder}/source/vendor/zenoh-gateway/vendor/fzstd.js`), "and what it imports")
        assert(await exists(`${folder}/source/vendor/zenoh-gateway/LICENSE`), "with its license")
        assert(await exists(`${folder}/source/vendor/zenoh-gateway/vendor/fzstd.LICENSE`))
        assert(!out.includes("skip"), out)
    } finally {
        await Deno.remove(folder, { recursive: true })
    }
})

Deno.test("vendor.js: an app's pre-0.20.4 zenoh_gateway_client.js is replaced by source/vendor/zenoh-gateway/", async () => {
    const folder = await Deno.makeTempDir()
    try {
        await Deno.mkdir(`${folder}/source`)
        for (const file of ["zenoh.js", "zenoh_gateway_client.js"]) {
            await Deno.writeTextFile(`${folder}/source/${file}`, "old")
        }
        const out = await run(folder)
        assert(!(await exists(`${folder}/source/zenoh_gateway_client.js`)))
        assert(await exists(`${folder}/source/vendor/zenoh-gateway/zenoh_gateway.js`))
        assert(!out.includes("skip"), out)
    } finally {
        await Deno.remove(folder, { recursive: true })
    }
})

Deno.test("vendor.js --index: an app's old first-paint block is replaced in place by the per-browser one", async () => {
    const folder = await Deno.makeTempDir()
    try {
        await Deno.writeTextFile(`${folder}/mod.js`, "")
        const old =
            '<!-- dim-app first-paint (old) -->\n<script>localStorage.getItem("portal.theme")</script>\n<!-- /dim-app first-paint -->'
        await Deno.writeTextFile(
            `${folder}/index.html`,
            `<html>\n<head>\n    <meta charset="utf-8">\n    ${old}\n    <title>x</title>\n</head>\n</html>\n`,
        )
        await run(folder, "--index", `${folder}/index.html`)
        const html = await Deno.readTextFile(`${folder}/index.html`)
        assertEquals(html.match(/<!-- dim-app first-paint/g)?.length, 1)
        assert(html.includes('localStorage.getItem("dimos.theme")') && html.includes("dimos.theme.default"))
        assert(html.includes("--dimos-desktop--primary--bg--page") && html.includes("<title>x</title>"))
    } finally {
        await Deno.remove(folder, { recursive: true })
    }
})
