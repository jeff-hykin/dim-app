// deno test -A tests/hardware_test.js
import { assertEquals, assertRejects } from "jsr:@std/assert@1"
import { hardwareModel, namedFiles } from "../source/hardware.js"

const USD = `#usda 1.0
def Mesh "base" { asset file = @files/meshes/base.stl@ }
def Mesh "leg" { asset file = @files/meshes/leg.stl@ }
def Mesh "again" { asset file = @files/meshes/base.stl@ }
def Xform "elsewhere" ( references = @./other.usda@ ) {}
`

/** A fetch serving one hardware module, "arm": its USD and two of the three files it names. */
function fakeGateway() {
    const asked = []
    const fetch = (url) => {
        const parsed = new URL(url)
        asked.push(parsed.pathname + parsed.search)
        if (parsed.pathname === "/gateways/dimos/catalog/modules/arm/base_usd") {
            return Promise.resolve(Response.json({ usd: USD, filesDir: "files" }))
        }
        if (parsed.pathname === "/gateways/dimos/catalog/modules/arm/hardware_files") {
            const files = Object.fromEntries(
                parsed.searchParams.getAll("path").map((path) => [path, path.endsWith("leg.stl") ? null : btoa(path)]),
            )
            return Promise.resolve(Response.json({ files }))
        }
        return Promise.resolve(Response.json({ error: "camera is not a hardware module" }, { status: 404 }))
    }
    return { fetch, asked }
}

Deno.test("namedFiles: the USD's asset paths under filesDir, each once", () => {
    assertEquals(namedFiles(USD, "files"), ["files/meshes/base.stl", "files/meshes/leg.stl"])
    assertEquals(namedFiles("#usda 1.0\n", "files"), [])
})

Deno.test("hardwareModel: the USD, then every file it names in one call, as bytes", async () => {
    const gateway = fakeGateway()
    const model = await hardwareModel("arm", { origin: "http://h:7341", fetch: gateway.fetch })
    assertEquals(model.usd, USD)
    assertEquals(Object.keys(model.files), ["files/meshes/base.stl"]) // leg.stl: the gateway doesn't have it
    assertEquals(new TextDecoder().decode(model.files["files/meshes/base.stl"]), "files/meshes/base.stl")
    assertEquals(gateway.asked, [
        "/gateways/dimos/catalog/modules/arm/base_usd",
        "/gateways/dimos/catalog/modules/arm/hardware_files?path=files%2Fmeshes%2Fbase.stl&path=files%2Fmeshes%2Fleg.stl",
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
