// deno test -A tests/rpc_test.js
// The hex fixtures are dimos's own CBOR (dimos/protocol/encode/cbor.py `encode`), so decoding them checks dim-app against
// what a dimos module sends.
import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1"
import {
    callRpc,
    convertBySignature,
    decodeCbor,
    DimRpcError,
    encodeCbor,
    isCoordinatorAddress,
    isRpcAddress,
    listModules,
    moduleAddress,
    MSG_REF,
    ndarray,
    rpcMsg,
    rpcName,
} from "../source/rpc.js"

const hex = (text) => Uint8Array.from(text.match(/../g), (byte) => parseInt(byte, 16))
const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")

// {"tup": (1, "x"), "set": {3}, "big": 2**60, "huge": -(2**70), "f32": np.float32(1.5),
//  "arr": np.arange(6, dtype="<i4").reshape(2, 3), "vec": np.array([1.0, 2.5]), "keys": {1: "one"}, "bytes": b"\0\1"}
const RESULT = "a963747570d90fc88201617863736574d90fca8103636269671b10000000000000006468756765c3493fffffffffffffffff" +
    "63663332d90fcd82633c6634440000c03f63617272d90fcc83633c6934820203581800000000010000000200000003000000040000000500" +
    "000063766563d90fcc83633c6638810250000000000000f03f0000000000000440646b657973a101636f6e65656279746573420001"
// Vector3(1, 2, 3)
const VECTOR3 =
    "d90fcf82782864696d6f732e6d7367732e67656f6d657472795f6d7367732e566563746f72333a566563746f72335820ae7e5fba5e" +
    "eca11e3ff000000000000040000000000000004008000000000000"
// serialize_exception(ValueError("bad", 3)), its traceback shortened
const EXCEPTION =
    "a469747970655f6e616d656a56616c75654572726f726b747970655f6d6f64756c65686275696c74696e736461726773d90fc8" +
    "8263626164036974726163656261636b783a54726163656261636b20286d6f737420726563656e742063616c6c206c617374293a0a56616c" +
    "75654572726f723a202827626164272c2033290a"

/** A one-type codec: geometry_msgs.Vector3 as its LCM bytes (fingerprint + 3 big-endian doubles). */
const VECTOR3_FP = hex("ae7e5fba5eeca11e")
const encodeMsg = (type, { x = 0, y = 0, z = 0 }) => {
    assertEquals(type, "geometry_msgs.Vector3")
    const bytes = new Uint8Array(32)
    bytes.set(VECTOR3_FP)
    const view = new DataView(bytes.buffer)
    ;[x, y, z].forEach((value, index) => view.setFloat64(8 + index * 8, value))
    return bytes
}
const decodeMsg = (type, bytes) => {
    assertEquals(type, "geometry_msgs.Vector3")
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    return { x: view.getFloat64(8), y: view.getFloat64(16), z: view.getFloat64(24) }
}

Deno.test("rpcName: <instance>.<method>, the only form", () => {
    assertEquals(rpcName("Navigator.plan_to"), {
        instance: "Navigator",
        method: "plan_to",
        key: "dimos/rpc/Navigator/plan_to",
    })
    assertEquals(rpcName("fleet/robot0/navigator.plan").instance, "fleet/robot0/navigator")
    assertEquals(rpcName("runs/ab12/modules/Arm.stop").key, "dimos/rpc/runs/ab12/modules/Arm/stop")
    for (const bad of ["plan_to", "Navigator/plan_to", "dimos/rpc/Arm/stop", "a.b.c", "/Arm.stop", "Arm.", ".stop"]) {
        assertThrows(() => rpcName(bad), Error, "not a module method")
    }
})

// Coordinator.list_modules of a run with one plain instance and two namespaced copies of a class
const MODULES = [
    ["Navigator", "dimos.nav.Navigator", ["plan_to"], "runs/ab12/modules/Navigator", "Navigator"],
    [
        "GO2Connection",
        "dimos.go2.GO2Connection",
        ["stop"],
        "runs/ab12/modules/robot0/go2connection",
        "robot0/go2connection",
    ],
    [
        "GO2Connection",
        "dimos.go2.GO2Connection",
        ["stop"],
        "runs/ab12/modules/robot1/go2connection",
        "robot1/go2connection",
    ],
]

Deno.test("moduleAddress: by instance name, else by a class with one instance", () => {
    assertEquals(moduleAddress(MODULES, "Navigator"), "runs/ab12/modules/Navigator")
    assertEquals(moduleAddress(MODULES, "robot1/go2connection"), "runs/ab12/modules/robot1/go2connection")
    const renamed = [["Navigator", "dimos.nav.Navigator", [], "runs/ab12/modules/planner", "planner"]]
    assertEquals(moduleAddress(renamed, "Navigator"), "runs/ab12/modules/planner")
    assertEquals(moduleAddress(MODULES, "Arm"), undefined)
    assertEquals(moduleAddress(null, "Arm"), undefined)
    assertThrows(() => moduleAddress(MODULES, "GO2Connection"), Error, "robot0/go2connection, robot1/go2connection")
    const twoRuns = [MODULES[0], [
        "Navigator",
        "dimos.nav.Navigator",
        [],
        "runs/r1/hosts/h1/modules/Navigator",
        "Navigator",
    ]]
    assertEquals(moduleAddress(twoRuns, "Navigator"), "runs/ab12/modules/Navigator") // the first listed
    assertEquals(moduleAddress(twoRuns.toReversed(), "Navigator"), "runs/r1/hosts/h1/modules/Navigator")
})

Deno.test("listModules: a plain run's Coordinator, then hosted runs' Hosts in address order", async () => {
    const bytes = (value) => encodeCbor(value, encodeMsg)
    const host = (h) => [["Arm", "a.Arm", [], `runs/r1/hosts/${h}/modules/Arm`, "Arm"]]
    const asked = []
    const client = {
        get(key) {
            asked.push(key)
            if (key.startsWith("dimos/rpc/Coordinator/")) {
                return Promise.resolve([{ key, bytes: bytes([MODULES[0]]) }])
            }
            return Promise.resolve([{ key, bytes: bytes(host("h2")) }, { key, bytes: bytes(host("h1")) }])
        },
    }
    const listed = await listModules(client, { decodeMsg })
    assertEquals(listed.map((descriptor) => descriptor[3]), [
        "runs/ab12/modules/Navigator",
        "runs/r1/hosts/h1/modules/Arm",
        "runs/r1/hosts/h2/modules/Arm",
    ])
    assertEquals(asked, ["dimos/rpc/Coordinator/list_modules", "dimos/rpc/runs/*/hosts/*/coordinator/list_modules"])
    const none = await assertRejects(() => listModules({ get: () => Promise.resolve([]) }, { decodeMsg }), DimRpcError)
    assertEquals(none.code, "no_answer")
})

Deno.test("isRpcAddress: the Coordinator and runs/ addresses go as they are", () => {
    assert(isRpcAddress("Coordinator") && isRpcAddress("runs/ab12/modules/Navigator"))
    assert(!isRpcAddress("Navigator") && !isRpcAddress("fleet/robot0/navigator"))
    assert(isCoordinatorAddress("Coordinator") && isCoordinatorAddress("runs/r1/hosts/h1/coordinator"))
    assert(!isCoordinatorAddress("runs/r1/hosts/h1/modules/coordinator"))
})

Deno.test("decodeCbor: what a dimos module returns", () => {
    const value = decodeCbor(hex(RESULT), decodeMsg)
    assertEquals(value.tup, [1, "x"])
    assertEquals(value.set, [3])
    assertEquals(value.big, 2n ** 60n)
    assertEquals(value.huge, -(2n ** 70n))
    assertEquals(value.f32, 1.5)
    assertEquals(value.arr, { dtype: "<i4", shape: [2, 3], data: new Int32Array([0, 1, 2, 3, 4, 5]) })
    assertEquals(value.vec, new Float64Array([1, 2.5]))
    assertEquals(value.keys, { "1": "one" })
    assertEquals(value.bytes, new Uint8Array([0, 1]))
})

Deno.test("messages: decoded by type, and a decoded one goes back as its own class", () => {
    const vector = decodeCbor(hex(VECTOR3), decodeMsg)
    assertEquals(vector, { x: 1, y: 2, z: 3 })
    assertEquals(vector[MSG_REF], "dimos.msgs.geometry_msgs.Vector3:Vector3")
    assertEquals(toHex(encodeCbor(vector, encodeMsg)), VECTOR3)
    assertEquals(toHex(encodeCbor(rpcMsg("geometry_msgs.Vector3", { x: 1, y: 2, z: 3 }), encodeMsg)), VECTOR3)
})

Deno.test("encodeCbor: numbers, bytes and arrays as dimos decodes them", () => {
    // [[1, -1, 1.5, -0.0, 2**62], {}]
    assertEquals(
        toHex(encodeCbor([[1, -1, 1.5, -0, 2n ** 62n], {}], encodeMsg)),
        "82850120fb3ff8000000000000fb80000000000000001b4000000000000000a0",
    )
    assertEquals(toHex(encodeCbor(new Uint8Array([1, 2]), encodeMsg)), "420102")
    // dimos encode() of np.array([1.0, 2.5]) and np.arange(4, dtype="<i2").reshape(2, 2)
    assertEquals(
        toHex(encodeCbor(new Float64Array([1, 2.5]), encodeMsg)),
        "d90fcc83633c6638810250000000000000f03f0000000000000440",
    )
    assertEquals(
        toHex(encodeCbor(ndarray(new Int16Array([0, 1, 2, 3]), [2, 2]), encodeMsg)),
        "d90fcc83633c6932820202480000010002000300",
    )
    assertThrows(() => encodeCbor(ndarray(new Int16Array(3), [2, 2]), encodeMsg), TypeError, "doesn't hold")
    assertThrows(() => encodeCbor(new Date(), encodeMsg), TypeError, "Date instance")
    assertThrows(() => encodeCbor(2n ** 64n, encodeMsg), TypeError, "64 bits")
})

/** A gateway client whose get() answers with `replies` and records what it was asked. */
function fakeClient(replies) {
    const asked = []
    return {
        asked,
        get(key, options) {
            asked.push({ key, ...options })
            return Promise.resolve(replies)
        },
    }
}

Deno.test("callRpc: sends [args, kwargs] and returns the decoded result", async () => {
    const client = fakeClient([{ key: "dimos/rpc/Nav/plan", bytes: hex(VECTOR3), encoding: "zenoh/bytes" }])
    const result = await callRpc(client, "Nav.plan", { goal: rpcMsg("geometry_msgs.Vector3", { x: 1 }) }, {
        encodeMsg,
        decodeMsg,
    })
    assertEquals(result, { x: 1, y: 2, z: 3 })
    const [{ key, payload, target, consolidation }] = client.asked
    assertEquals([key, target, consolidation], ["dimos/rpc/Nav/plan", "all", "none"])
    const sent = decodeCbor(payload, decodeMsg)
    assertEquals(sent, [[], { goal: { x: 1, y: 0, z: 0 } }])
})

Deno.test("callRpc: a raised exception rejects with its type, args and traceback", async () => {
    const client = fakeClient([{ key: null, bytes: hex(EXCEPTION), error: true, encoding: "dimos/rpc-exception" }])
    const error = await assertRejects(() => callRpc(client, "Arm.move", [1], { encodeMsg, decodeMsg }), DimRpcError)
    assertEquals(
        [error.code, error.message, error.typeName, error.typeModule, error.args],
        ["exception", "ValueError: bad, 3", "ValueError", "builtins", ["bad", 3]],
    )
    assert(error.traceback.startsWith("Traceback"))
})

Deno.test("callRpc: nobody serving the method is no_answer", async () => {
    const error = await assertRejects(
        () => callRpc(fakeClient([]), "Arm.move", [], { encodeMsg, decodeMsg }),
        DimRpcError,
    )
    assertEquals(error.code, "no_answer")
})

Deno.test("convertBySignature: plain objects given to message-typed parameters become messages", () => {
    // get_rpc_signatures' params of `def move(goal: Vector3, speed: float, *, via: Vector3 | None = None)`
    const params = [
        { name: "goal", kind: "POSITIONAL_OR_KEYWORD", annotation: "dimos.msgs.geometry_msgs.Vector3:Vector3" },
        { name: "speed", kind: "POSITIONAL_OR_KEYWORD", annotation: "builtins:float" },
        { name: "via", kind: "KEYWORD_ONLY", annotation: "builtins:object" },
    ]
    const isMsgType = (type) => type === "geometry_msgs.Vector3"
    const [args, kwargs] = convertBySignature(params, [{ x: 1 }, 0.5], { via: { x: 2 } }, isMsgType)
    assertEquals(
        toHex(encodeCbor(args[0], encodeMsg)),
        toHex(encodeCbor(rpcMsg("geometry_msgs.Vector3", { x: 1 }), encodeMsg)),
    )
    assertEquals([args[1], kwargs.via], [0.5, { x: 2 }])
    const [byName] = convertBySignature(params, [], { goal: { y: 3 } }, isMsgType).slice(1)
    assertEquals(decodeCbor(encodeCbor(byName.goal, encodeMsg), decodeMsg), { x: 0, y: 3, z: 0 })
})

Deno.test("convertBySignature: a dimos message class the codec can't encode is still sent as that message", () => {
    const params = [{
        name: "trajectory",
        kind: "POSITIONAL_OR_KEYWORD",
        annotation: "dimos.msgs.trajectory_msgs.JointTrajectory:JointTrajectory",
    }]
    const [[sent]] = convertBySignature(params, [{ points: [] }], {}, () => false)
    const encodeUnknown = (type) => {
        throw new Error(`${type} has no LCM schema`)
    }
    assertThrows(() => encodeCbor(sent, encodeUnknown), Error, "trajectory_msgs.JointTrajectory has no LCM schema")
})
