#!/usr/bin/env -S deno run --allow-read --allow-write --allow-run --allow-env --allow-net
// Re-vendors Desktop's ui/tools/theme_resolve.ts as source/theme_resolve.js (types stripped): deno run -A tools/vendor_theme_resolve.js <Desktop checkout> [<commit>]
import ts from "npm:typescript@5.9.3"

const UPSTREAM = "https://github.com/dimensionalOS/dimos-desktop"
const PATH = "ui/tools/theme_resolve.ts"
const [checkout, commit = "HEAD"] = Deno.args
if (!checkout) {
    console.error("usage: vendor_theme_resolve.js <path of a dimos-desktop checkout> [<commit>]")
    Deno.exit(1)
}
const git = async (...args) => {
    const { code, stdout, stderr } = await new Deno.Command("git", { args, stdout: "piped", stderr: "piped" }).output()
    if (code !== 0) {
        throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(stderr)}`)
    }
    return new TextDecoder().decode(stdout)
}
const full = (await git("-C", checkout, "rev-parse", commit)).trim()
const short = full.slice(0, 8)
const source = await git("-C", checkout, "show", `${full}:${PATH}`)
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: false },
})
const header = [
    "// deno-lint-ignore-file",
    "// deno-fmt-ignore-file",
    "// @ts-nocheck",
    `// ${UPSTREAM} ${PATH} at ${short} (${full}), types stripped by tools/vendor_theme_resolve.js; do not edit`,
    "",
].join("\n")
const target = new URL("../source/theme_resolve.js", import.meta.url).pathname
await Deno.writeTextFile(target, header + outputText)
console.log(`${PATH} at ${short} → source/theme_resolve.js`)
