// deno test -A tests/hardware_test.js
import { assertEquals, assertRejects } from "jsr:@std/assert@1"
import { hardwareModel, namedFiles } from "../source/hardware.js"

const USD = `#usda 1.0
def Mesh "base" ( prepend references = @files/meshes/base.usda@ ) {}
def Mesh "leg" { asset file = @files/meshes/leg.stl@ }
def Mesh "again" { asset file = @files/meshes/base.usda@ }
def Xform "elsewhere" ( references = @./other.usda@ ) {}
`
// the gateway serves the files under their names; a USD among them names more relative to itself
const SERVED = {
    "files/meshes/base.usda": `#usda 1.0
def Mesh "mesh" ( prepend references = @base.stl@ ) { asset inputs:file = @../skin.png@ }
def Shader "outside" { asset inputs:file = @../../escape.png@ }
`,
    "files/meshes/base.stl": "solid base",
    "files/skin.png": "png bytes",
}

/** A fetch serving one hardware module, "arm": its USD and the files in SERVED (leg.stl is missing). */
function fakeGateway() {
    const asked = []
    const fetch = (url) => {
        const parsed = new URL(url)
        if (parsed.pathname === "/gateways/dimos/catalog/modules/arm/base_usd") {
            asked.push("base_usd")
            return Promise.resolve(Response.json({ usd: USD, filesDir: "files" }))
        }
        if (parsed.pathname === "/gateways/dimos/catalog/modules/arm/hardware_files") {
            const paths = parsed.searchParams.getAll("path")
            asked.push(paths)
            const files = Object.fromEntries(paths.map((path) => [path, path in SERVED ? btoa(SERVED[path]) : null]))
            return Promise.resolve(Response.json({ files }))
        }
        return Promise.resolve(Response.json({ error: "camera is not a hardware module" }, { status: 404 }))
    }
    return { fetch, asked }
}

Deno.test("namedFiles: the root USD's files/ paths, and a file's own names relative to it", () => {
    assertEquals(namedFiles(USD, "files"), ["files/meshes/base.usda", "files/meshes/leg.stl"])
    assertEquals(namedFiles(SERVED["files/meshes/base.usda"], "files", "files/meshes/base.usda"), [
        "files/meshes/base.stl",
        "files/skin.png",
    ])
    assertEquals(namedFiles("#usda 1.0\n", "files"), [])
})

Deno.test("hardwareModel: the USD, then the files it names and the ones they name, one batch call per round", async () => {
    const gateway = fakeGateway()
    const model = await hardwareModel("arm", { origin: "http://h:7341", fetch: gateway.fetch })
    assertEquals(model.usd, USD)
    assertEquals(Object.keys(model.files).sort(), ["files/meshes/base.stl", "files/meshes/base.usda", "files/skin.png"])
    assertEquals(new TextDecoder().decode(model.files["files/skin.png"]), "png bytes")
    assertEquals(gateway.asked, [
        "base_usd",
        ["files/meshes/base.usda", "files/meshes/leg.stl"],
        ["files/meshes/base.stl", "files/skin.png"],
    ])
})

Deno.test("hardwareModel: a module that isn't hardware rejects with the gateway's reason", async () => {
    const gateway = fakeGateway()
    await assertRejects(
        () => hardwareModel("camera", { href: "http://h:7341/apps/my-app/", fetch: gateway.fetch }),
        Error,
        "404 camera is not a hardware module",
    )
})
