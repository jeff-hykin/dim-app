// deno test -A tests/dim_app_test.js
import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1"
import { DimApp, dimosKey } from "../source/dim_app.js"
import { decodeCbor, DimRpcError, encodeCbor, rpcMsg } from "../source/rpc.js"
import { fakes, INFO, tick } from "./test_fakes.js"

const HREF = "http://h:7341/apps/my-app/"
const MSGS_TS = new URL(`file://${Deno.env.get("HOME")}/repos/dimos_server_live/dimos/gateway/msgs/msgs.ts`)
const hasRealMsgs = (() => {
    try {
        return Deno.statSync(MSGS_TS).isFile
    } catch {
        return false
    }
})()

/** A codec module with one type, "test_msgs.Num": one byte → { n }. */
function fakeMsgs() {
    const Num = {
        name: "test_msgs.Num",
        decode: (bytes) => ({ n: bytes[0] }),
        encode: (value) => new Uint8Array([value.n ?? 0]),
        zenohKey: (topic) => `${topic}/test_msgs.Num`,
    }
    const typeOfChannel = (key) => {
        const name = key.slice(key.lastIndexOf("/") + 1)
        return /^\w+\.\w+$/.test(name) ? name : undefined
    }
    return {
        test_msgs: { Num },
        typeOfChannel,
        lookup: (name) => {
            if (name !== Num.name) {
                throw new Error(`unknown message type ${name}`)
            }
            return Num
        },
        decodeChannel: (key, bytes) => {
            if (typeOfChannel(key) !== Num.name) {
                throw new Error(`no message type for ${key}`)
            }
            return Num.decode(bytes)
        },
    }
}

/** Runs `body(app, client)` with a DimApp on a fake gateway, closing the shared connection after. */
async function withApp(options, body) {
    const fake = fakes()
    const app = new DimApp({ href: HREF, connect: fake.connect, fetch: fake.fetch, ...options })
    try {
        await app.zenoh.ready
        await app.msgsReady
        await body(app, fake.clients[0])
    } finally {
        app.zenoh.close()
    }
}

Deno.test("dimosKey: a topic name, with or without its slashes or dimos/", () => {
    assertEquals(dimosKey("odom"), "dimos/odom")
    assertEquals(dimosKey("/odom/"), "dimos/odom")
    assertEquals(dimosKey("dimos/map/cloud"), "dimos/map/cloud")
    assertThrows(() => dimosKey("/"))
})

Deno.test("DimApp: msgDecodeEndpoint is required", () => {
    assertThrows(() => new DimApp({ href: HREF }), Error, "DimApp needs msgDecodeEndpoint")
})

Deno.test("DimApp: subscribe decodes by the key's type; unknown types come raw with one warning", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        const seen = []
        const off = app.subscribe("odom", (message, info) => seen.push([message, info.key, info.type]))
        await tick()
        assertEquals(client.open().map((s) => [s.key, s.options.delivery]), [["dimos/odom/*", "latest"]])
        const warnings = []
        const warn = console.warn
        console.warn = (...args) => warnings.push(args[0])
        try {
            client.put("dimos/odom/test_msgs.Num", new Uint8Array([7]))
            client.put("dimos/odom/other_msgs.Thing", new Uint8Array([1, 2]))
            client.put("dimos/odom/other_msgs.Thing", new Uint8Array([3]))
        } finally {
            console.warn = warn
        }
        assertEquals(seen[0], [{ n: 7 }, "dimos/odom/test_msgs.Num", "test_msgs.Num"])
        assertEquals([...seen[1][0]], [1, 2])
        assertEquals(seen[1][2], "other_msgs.Thing")
        assertEquals([...seen[2][0]], [3])
        assertEquals(warnings.length, 1)
        off()
        assertEquals(client.open().length, 0)
    })
})

Deno.test("DimApp: subscribe with a type and reliable delivery; info.receivedAt; unsubscribe before the codec loads", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        let info = null
        app.subscribe("/battery", (_, i) => (info = i), { type: "test_msgs.Num", delivery: "reliable" })
        const off = app.subscribe("never", () => {})
        off() // before the codec promise settles: never opens
        await tick()
        assertEquals(client.open().map((s) => [s.key, s.options.delivery]), [[
            "dimos/battery/test_msgs.Num",
            "reliable",
        ]])
        const before = Date.now()
        client.put("dimos/battery/test_msgs.Num", new Uint8Array([1]))
        assert(info.receivedAt >= before)
    })
})

Deno.test("DimApp: publish encodes by type name or type object; publisher puts and arms a deadman", async () => {
    await withApp({ msgs: fakeMsgs(), connectOptions: { heartbeatHz: 5 } }, async (app, client) => {
        await app.publish("cmd", "test_msgs.Num", { n: 5 })
        await app.publish("cmd", app.msgs.test_msgs.Num, { n: 6 })
        assertEquals(client.puts.map(([key, bytes]) => [key, [...bytes]]), [
            ["dimos/cmd/test_msgs.Num", [5]],
            ["dimos/cmd/test_msgs.Num", [6]],
        ])
        await assertRejects(() => app.publish("cmd", "nope.Nope", {}), Error, "unknown message type")
        const publisher = await app.publisher("cmd", "test_msgs.Num", { delivery: "latest" })
        await publisher.setDeadman({})
        publisher.put({ n: 9 })
        const raw = client.publishers[0]
        assertEquals([raw.key, raw.options, [...raw.sent[0]], [...raw.deadman]], [
            "dimos/cmd/test_msgs.Num",
            { delivery: "latest" },
            [9],
            [0],
        ])
        publisher.close()
        assert(raw.closed)
    })
})

// Safety (e2e F9): opening a page must not drive. Nothing reaches the gateway, not even an armed deadman (which the
// gateway publishes when a heartbeat lapses or the page goes away), until the user's first drive put().
Deno.test("DimApp publisher: zero publishes and no deadman until the first put()", async () => {
    await withApp({ msgs: fakeMsgs(), connectOptions: { heartbeatHz: 5 } }, async (app, client) => {
        const publisher = await app.publisher("cmd_vel", "test_msgs.Num", { delivery: "latest" })
        await publisher.setDeadman({ n: 0 })
        let tripped = null
        publisher.onTripped((reason) => (tripped = reason))
        await tick(20)
        assertEquals([client.puts.length, client.publishers.length, publisher.raw, publisher.armed], [
            0,
            0,
            null,
            false,
        ])
        assertEquals(tripped, null)
        await publisher.clearDeadman()
        publisher.close()
        assertEquals([client.puts.length, client.publishers.length], [0, 0])
    })
})

Deno.test("DimApp publisher: a drive arms the deadman, the stop disarms it, idle stays silent", async () => {
    await withApp({ msgs: fakeMsgs(), connectOptions: { heartbeatHz: 5 } }, async (app, client) => {
        const publisher = await app.publisher("cmd_vel", "test_msgs.Num")
        await publisher.setDeadman({ n: 0 })
        publisher.put({ n: 3 })
        publisher.put({ n: 3 })
        const raw = client.publishers[0]
        assert(publisher.armed)
        assertEquals(raw.deadmanLog, [["set", [0]]]) // armed once, not per put
        publisher.put({ n: 0 }) // the release: the stop goes out, then the deadman is cleared
        await tick()
        assertEquals([publisher.armed, raw.deadman, raw.deadmanLog.at(-1)], [false, null, ["clear"]])
        assertEquals(raw.sent.map((bytes) => bytes[0]), [3, 3, 0])
        const sentBefore = client.puts.length
        await tick(20)
        assertEquals(client.puts.length, sentBefore) // idle: nothing more
        publisher.put({ n: 2 }) // driving again re-arms
        assert(publisher.armed)
        await publisher.stop() // stop(): the deadman's value, then disarmed
        assertEquals([publisher.armed, raw.sent.at(-1)[0], raw.deadmanLog.length], [false, 0, 4])
        publisher.close()
    })
})

Deno.test("DimApp publisher: setDeadman needs a heartbeat; a closed publisher refuses puts", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        const publisher = await app.publisher("cmd_vel", "test_msgs.Num")
        assertThrows(() => publisher.setDeadman({}), Error, "heartbeat")
        assertThrows(() => publisher.stop(), Error, "setDeadman")
        publisher.close()
        assertThrows(() => publisher.put({ n: 1 }), Error, "closed")
        assertEquals(client.puts.length, 0)
    })
})

/** Runs `body(baseUrl)` with a local server that answers 404 to everything. */
async function withServer(body) {
    const server = Deno.serve(
        { port: 0, hostname: "127.0.0.1", onListen() {} },
        (request) =>
            new URL(request.url).pathname === "/msgs.js"
                ? new Response(moduleText, { headers: { "content-type": "text/javascript" } })
                : new Response("not found", { status: 404 }),
    )
    try {
        await body(`http://127.0.0.1:${server.addr.port}`)
    } finally {
        await server.shutdown()
    }
}

/** Runs `body()` with console.warn/debug captured: `{ warnings, debugs }`. */
async function quietly(body) {
    const logged = { warnings: [], debugs: [] }
    const { warn, debug } = console
    console.warn = (...args) => logged.warnings.push(args)
    console.debug = (...args) => logged.debugs.push(args)
    try {
        await body(logged)
    } finally {
        Object.assign(console, { warn, debug })
    }
}

Deno.test("DimApp: an endpoint that 404s falls back to the bundled codec, with one debug line and no warning", async () => {
    await withServer(async (base) => {
        await quietly(async (logged) => {
            await withApp({ msgDecodeEndpoint: `${base}/gateways/dimos/msgs.js` }, async (app, client) => {
                assertEquals(typeof app.msgs?.decodeChannel, "function")
                const seen = []
                app.subscribe("cmd_vel", (message, info) => seen.push([message, info.type]))
                await tick()
                await app.publish("cmd_vel", "geometry_msgs.Twist", { linear: { x: 0.5 } })
                assertEquals(client.puts[0][0], "dimos/cmd_vel/geometry_msgs.Twist")
                assertEquals(seen, [[
                    { linear: { x: 0.5, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
                    "geometry_msgs.Twist",
                ]])
            })
            assertEquals(logged.warnings, [])
            assertEquals(logged.debugs.length, 1)
        })
    })
})

Deno.test("DimApp: an endpoint that throws (or can't be reached) falls back too", async () => {
    await quietly(async (logged) => {
        for (const endpoint of ["data:text/javascript,throw new Error('boom')", "http://127.0.0.1:1/msgs.js"]) {
            await withApp({ msgDecodeEndpoint: endpoint }, (app) => {
                assertEquals(typeof app.msgs?.lookup("nav_msgs.Odometry")?.decode, "function", endpoint)
            })
        }
        assertEquals(logged.warnings, [])
    })
})

Deno.test("DimApp: a working endpoint wins over the bundled codec", async () => {
    await quietly(async (logged) => {
        const endpoint = "data:text/javascript,export const fromEndpoint = true"
        await withApp({ msgDecodeEndpoint: endpoint }, (app) => {
            assertEquals(app.msgs.fromEndpoint, true)
        })
        assertEquals(logged.debugs, [])
    })
})

Deno.test({
    name: "DimApp: round trip through the real generated msgs.ts (imported by msgDecodeEndpoint)",
    ignore: !hasRealMsgs,
    fn: async () => {
        await withApp({ msgDecodeEndpoint: MSGS_TS.href }, async (app, client) => {
            assertEquals(app.msgDecodeEndpoint, MSGS_TS.href)
            const seen = []
            app.subscribe("cmd_vel", (message, info) => seen.push([message, info.type]))
            await tick()
            await app.publish("cmd_vel", "geometry_msgs.Twist", { linear: { x: 0.3 }, angular: { z: -1 } })
            assertEquals(client.puts[0][0], "dimos/cmd_vel/geometry_msgs.Twist")
            assertEquals(seen, [[
                { linear: { x: 0.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: -1 } },
                "geometry_msgs.Twist",
            ]])
        })
    },
})

Deno.test("DimApp: subscribe's update() changes the running subscription in place; before it opens, it opens with them", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        const off = app.subscribe("camera", () => {}, { maxHz: 10 })
        const early = app.subscribe("lidar", () => {}, { maxHz: 5 })
        await early.update({ maxHz: 2, playoutDelay: [100, 400] }) // the codec promise hasn't let it open yet
        await tick()
        assertEquals(client.open().map((s) => [s.key, s.options]), [
            ["dimos/camera/*", { delivery: "latest", maxHz: 10 }],
            ["dimos/lidar/*", { delivery: "latest", maxHz: 2, playoutDelay: [100, 400] }],
        ])
        await off.update({ maxHz: 30, playoutDelay: [100, 400] })
        assertEquals(client.subscriptions.length, 2)
        assertEquals(client.subscriptions[0].updates, [{ maxHz: 30, playoutDelay: [100, 400] }])
        off.unsubscribe()
        early()
        assertEquals(client.open().length, 0)
        await assertRejects(() => off.update({ maxHz: 1 }), Error, "closed subscription")
    })
})

/**
 * A plain run whose Coordinator lists `modules()` ([class, path, rpcs, address, instance name]), hosted runs' Hosts
 * listing `hosted()` (one list per Host), and modules that echo.
 */
function serveRun(client, modules, hosted = () => []) {
    const reply = (value) => ({ key: "", bytes: encodeCbor(value, () => new Uint8Array()), encoding: "zenoh/bytes" })
    client.answer = (key, { payload }) => {
        if (key === "dimos/rpc/Coordinator/list_modules") {
            return modules().length ? [reply(modules())] : []
        }
        if (key === "dimos/rpc/runs/*/hosts/*/coordinator/list_modules") {
            return hosted().map(reply)
        }
        const served = [...modules(), ...hosted().flat()].find(([, , , address]) =>
            key.startsWith(`dimos/rpc/${address}/`)
        )
        if (!served || key.endsWith("/get_rpc_signatures")) {
            return served ? [reply([])] : []
        }
        return [reply({ at: key, sent: decodeCbor(payload, () => null) })]
    }
}
const called = (client) => client.queries.map(({ key }) => key)

Deno.test("DimApp.call: an instance name goes to the address the run's Coordinator gives, asked once", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        serveRun(client, () => [
            ["Navigator", "dimos.nav.Navigator", ["plan_to"], "runs/ab12/modules/Navigator", "Navigator"],
            ["Arm", "dimos.arm.Arm", ["move"], "runs/ab12/modules/fleet/robot0/arm", "fleet/robot0/arm"],
        ])
        const plan = await app.call("Navigator.plan_to", { x: 1 })
        assertEquals(plan, { at: "dimos/rpc/runs/ab12/modules/Navigator/plan_to", sent: [[], { x: 1 }] })
        await app.call("fleet/robot0/arm.move", [2])
        await app.call("Arm.move", [3]) // its class, which has one instance
        assertEquals(called(client), [
            "dimos/rpc/Coordinator/list_modules",
            "dimos/rpc/runs/*/hosts/*/coordinator/list_modules",
            "dimos/rpc/runs/ab12/modules/Navigator/get_rpc_signatures",
            "dimos/rpc/runs/ab12/modules/Navigator/plan_to",
            "dimos/rpc/runs/ab12/modules/fleet/robot0/arm/get_rpc_signatures",
            "dimos/rpc/runs/ab12/modules/fleet/robot0/arm/move",
            "dimos/rpc/runs/ab12/modules/fleet/robot0/arm/move",
        ])
    })
})

Deno.test("DimApp.call: a restarted run (new hex) is found again once its old address doesn't answer", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        let hex = "ab12"
        serveRun(
            client,
            () => [["Navigator", "n.Navigator", ["plan_to"], `runs/${hex}/modules/Navigator`, "Navigator"]],
        )
        await app.call("Navigator.plan_to", [])
        hex = "cd34"
        const after = await app.call("Navigator.plan_to", [])
        assertEquals(after.at, "dimos/rpc/runs/cd34/modules/Navigator/plan_to")
        assertEquals(called(client).filter((key) => key === "dimos/rpc/Coordinator/list_modules").length, 2)
    })
})

Deno.test("DimApp.call: the Coordinator and a full address go as they are; an unknown name is no_answer", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        serveRun(client, () => [["Navigator", "n.Navigator", ["plan_to"], "runs/ab12/modules/Navigator", "Navigator"]])
        const listed = await app.call("Coordinator.list_modules")
        assertEquals(listed[0][4], "Navigator")
        await app.call("runs/ab12/modules/Navigator.plan_to", [])
        assertEquals(called(client).filter((key) => key.endsWith("list_modules")).length, 1) // only the explicit one
        await app.call("runs/r1/hosts/h1/coordinator.list_modules").catch(() => {}) // a hosted one: no get_rpc_signatures
        assertEquals(called(client).at(-1), "dimos/rpc/runs/r1/hosts/h1/coordinator/list_modules")
        const error = await assertRejects(() => app.call("Arm.move", []), DimRpcError, "running: Navigator")
        assertEquals(error.code, "no_answer")
    })
})

Deno.test("DimApp.call: hosted runs' modules too; the same name is the plain run's, then the first Host's", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        const host = (h) => [
            ["Arm", "a.Arm", ["move"], `runs/r1/hosts/${h}/modules/Arm`, "Arm"],
            ["Arm", "a.Arm", ["move"], `runs/r1/hosts/${h}/modules/${h}/arm`, `${h}/arm`],
        ]
        let plain = []
        serveRun(client, () => plain, () => [host("h2"), host("h1")])
        assertEquals((await app.call("Arm.move", [])).at, "dimos/rpc/runs/r1/hosts/h1/modules/Arm/move")
        assertEquals((await app.call("h2/arm.move", [])).at, "dimos/rpc/runs/r1/hosts/h2/modules/h2/arm/move")
        assertEquals(
            (await app.call("runs/r1/hosts/h2/modules/Arm.move", [])).at,
            "dimos/rpc/runs/r1/hosts/h2/modules/Arm/move",
        )
        plain = [["Arm", "a.Arm", ["move"], "runs/ab12/modules/Arm", "Arm"]]
        await app.call("Nav.plan", []).catch(() => {}) // not listed: asks the Coordinators again
        assertEquals((await app.call("Arm.move", [])).at, "dimos/rpc/runs/ab12/modules/Arm/move")
    })
})

Deno.test("DimApp.call: no Coordinator answering is no_answer", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app, client) => {
        serveRun(client, () => [])
        const error = await assertRejects(() => app.call("Arm.move", []), DimRpcError, "no dimos Coordinator answered")
        assertEquals(error.code, "no_answer")
    })
})

/**
 * A fetch serving the zenoh-gateway discovery and a dimos gateway whose instances are `ids`: each CBOR call answers
 * `answer(id, method, request)` (a `{result, error}`), `GET active/modules` lists `listing`.
 */
function fakeGateway({ ids, listing = [], answer }) {
    const posts = []
    const serve = (url, init) => {
        const path = new URL(url).pathname
        if (path.endsWith("/gateways/desktop/management/gateways/zenoh")) {
            return Response.json(INFO)
        }
        if (path === "/gateways/dimos/active/modules") {
            return Response.json({ modules: listing })
        }
        const match = /^\/gateways\/dimos\/active\/modules\/([^/]+)\/rpcs\/([^/]+)$/.exec(path)
        if (!match || init.method !== "POST" || init.headers["content-type"] !== "application/cbor") {
            return new Response("no", { status: 404 })
        }
        const [, id, method] = match.map(decodeURIComponent)
        const request = decodeCbor(init.body, (type, bytes) => ({ type, bytes: [...bytes] }))
        posts.push([id, method, request])
        if (!ids.includes(id)) {
            return Response.json({ error: `no running module ${id}` }, { status: 404 })
        }
        if (method === "get_rpc_signatures") {
            return cborResponse({ result: [], error: null })
        }
        return cborResponse(answer(id, method, request))
    }
    return { fetch: (url, init = {}) => Promise.resolve(serve(url, init)), posts }
}
const cborResponse = (value) =>
    new Response(encodeCbor(value, (_type, value) => new Uint8Array([value.n])), {
        headers: { "content-type": "application/cbor" },
    })

Deno.test("DimApp.call http: CBOR to the dimos gateway, messages decoded both ways", async () => {
    const gateway = fakeGateway({
        ids: ["navigator"],
        answer: (_id, _method, request) => ({
            result: rpcMsg("test_msgs.Num", { n: request.kwargs.n.bytes[0] + 1 }),
            error: null,
        }),
    })
    await withApp({ msgs: fakeMsgs(), fetch: gateway.fetch }, async (app, client) => {
        const sent = rpcMsg("test_msgs.Num", { n: 4 })
        const got = await app.call("Navigator.plan_to", { n: sent }, { transport: "http", timeoutMs: 5000 })
        assertEquals(got, { n: 5 })
        assertEquals(gateway.posts.map(([id, method]) => `${id}.${method}`), [
            "navigator.get_rpc_signatures",
            "navigator.plan_to",
        ])
        assertEquals(gateway.posts[1][2], {
            args: [],
            kwargs: { n: { type: "test_msgs.Num", bytes: [4] } },
            timeout: 5,
        })
        assertEquals(client.queries, []) // nothing over zenoh
    })
})

Deno.test("DimApp.call http: the method's exception is a DimRpcError with its type and traceback", async () => {
    const gateway = fakeGateway({
        ids: ["navigator"],
        answer: () => ({
            result: null,
            error: { type_name: "ValueError", type_module: "builtins", args: ["bad x"], traceback: "Traceback ..." },
        }),
    })
    await withApp({ msgs: fakeMsgs(), fetch: gateway.fetch }, async (app) => {
        const error = await assertRejects(
            () => app.call("Navigator.plan_to", [1], { transport: "http" }),
            DimRpcError,
            "ValueError: bad x",
        )
        assertEquals([error.code, error.typeName, error.args, error.traceback], [
            "exception",
            "ValueError",
            ["bad x"],
            "Traceback ...",
        ])
    })
})

Deno.test("DimApp.call http: a namespaced instance's class name is found in the gateway's listing", async () => {
    const gateway = fakeGateway({
        ids: ["fleet:robot0:arm"],
        listing: [{ id: "fleet:robot0:arm", class: "Arm" }],
        answer: (id) => ({ result: id, error: null }),
    })
    await withApp({ msgs: fakeMsgs(), fetch: gateway.fetch }, async (app) => {
        assertEquals(await app.call("fleet/robot0/arm.move", [], { transport: "http" }), "fleet:robot0:arm")
        assertEquals(await app.call("Arm.move", [], { transport: "http" }), "fleet:robot0:arm")
        assertEquals(await app.call("Arm.move", [], { transport: "http" }), "fleet:robot0:arm") // kept: no 404 again
        const error = await assertRejects(() => app.call("Nope.move", [], { transport: "http" }), DimRpcError)
        assertEquals([error.code, error.status], ["no_answer", 404])
    })
})

Deno.test("DimApp.call: transport is webrtc or http; http takes an instance name", async () => {
    await withApp({ msgs: fakeMsgs() }, async (app) => {
        await assertRejects(() => app.call("Arm.move", [], { transport: "zenoh" }), Error, '"webrtc" or "http"')
        await assertRejects(
            () => app.call("Coordinator.list_modules", [], { transport: "http" }),
            Error,
            'an RPC address is "webrtc" only',
        )
    })
})
