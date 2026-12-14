// Types for rpc.js
export declare const EXCEPTION_ENCODING: "dimos/rpc-exception"
/** the Content-Type of the dimos gateway's CBOR RPC call */
export declare const CBOR_TYPE: "application/cbor"
/** A decoded message's Python class ("module:qualname"); a result passed back into a call stays that class. */
export declare const MSG_REF: unique symbol
export type RpcErrorCode = "exception" | "no_answer" | "bad_reply"
export declare class DimRpcError extends Error {
    constructor(code: RpcErrorCode, message: string, details?: Partial<DimRpcError>)
    readonly code: RpcErrorCode
    /** the method called */
    readonly method?: string
    /** the remote exception's class ("ValueError"), for code "exception" */
    readonly typeName?: string
    readonly typeModule?: string
    readonly args?: unknown[]
    /** the remote traceback, formatted */
    readonly traceback?: string
    /** the dimos gateway's HTTP status, for an http call it refused */
    status?: number
}
export interface RpcMsg {
    readonly type: string
    readonly value: unknown
}
export interface NdArray {
    readonly data: ArrayBufferView
    readonly shape: number[]
}
export interface CallOptions {
    /** keyword arguments (added to an `args` object) */
    kwargs?: Record<string, unknown>
    /** default 30000; the gateway caps it at 60000 */
    timeoutMs?: number
    /** DimApp.call: "webrtc" (default, a zenoh query over the zenoh-gateway) or "http" (through the dimos gateway) */
    transport?: "webrtc" | "http"
}
/** `{ instance, method, key }` of "<instance>.<method>" (key: `dimos/rpc/<instance>/<method>`, for an RPC address) */
export declare function rpcName(name: string): { instance: string; method: string; key: string }
/** "Coordinator": a plain run's Coordinator, the one RPC address that doesn't change between runs */
export declare const COORDINATOR: "Coordinator"
/** where Coordinators answer list_modules: a plain run's, and a hosted run's per Host */
export declare const LIST_MODULES_KEYS: string[]
/** whether `instance` is already an RPC address (a Coordinator, or `runs/...`) */
export declare function isRpcAddress(instance: string): boolean
/** whether `address` is a Coordinator's: "Coordinator" or `runs/<run>/hosts/<host>/coordinator` */
export declare function isCoordinatorAddress(address: string): boolean
/** Coordinator.list_modules' ModuleDescriptor: [class_name, qualified_path, rpc_names, rpc_name, instance_name] */
export type ModuleDescriptor = [string, string, string[], string, string]
/** every Coordinator's list_modules (a plain run's first, then hosted Hosts by address); no_answer when none answers */
export declare function listModules(
    client: unknown,
    options: { timeoutMs?: number; decodeMsg: (type: string, bytes: Uint8Array, ref: string) => unknown },
): Promise<ModuleDescriptor[]>
/** the RPC address of the first instance named `instance` (else the one instance of that class); undefined when none is */
export declare function moduleAddress(descriptors: ModuleDescriptor[] | null, instance: string): string | undefined
/** `dimos.msgs.<pkg>.<Type>:<Type>` for "<pkg>.<Type>" */
export declare function msgRef(type: string): string
export declare function msgTypeOfRef(ref: string): string
/** a message argument: `value` sent as dimos message type `type` ("<pkg>.<Type>") */
export declare function rpcMsg(type: string, value: unknown, ref?: string): RpcMsg
/** a NumPy array argument with a shape (`data` holds every element, row-major) */
export declare function ndarray(data: ArrayBufferView, shape: number[]): NdArray
/** `[args, kwargs]` with plain objects given to message-typed parameters (from get_rpc_signatures) made messages */
export declare function convertBySignature(
    params: { name: string; kind?: string; annotation?: string | null }[],
    args: unknown[],
    kwargs: Record<string, unknown>,
    isMsgType: (type: string) => boolean,
): [unknown[], Record<string, unknown>]
export declare function encodeCbor(value: unknown, encodeMsg: (type: string, value: unknown) => Uint8Array): Uint8Array
export declare function decodeCbor(
    bytes: Uint8Array,
    decodeMsg: (type: string, bytes: Uint8Array, ref: string) => unknown,
): unknown
export declare function callRpc(
    client: unknown,
    name: string,
    args: unknown[] | Record<string, unknown> | undefined,
    options: CallOptions & {
        encodeMsg: (type: string, value: unknown) => Uint8Array
        decodeMsg: (type: string, bytes: Uint8Array, ref: string) => unknown
        params?: { name: string; kind?: string; annotation?: string | null }[]
        isMsgType?: (type: string) => boolean
    },
): Promise<unknown>
/** dimos's serialized exception `{type_name, type_module, args, traceback}` as a DimRpcError "exception" */
export declare function rpcException(name: string, value: unknown): DimRpcError
/** the dimos gateway's id for an instance name: "robot0/navigator" → "robot0:navigator", "Navigator" → "navigator" */
export declare function gatewayModuleId(instance: string): string
/** callRpc over HTTP, through the dimos gateway of the Desktop at `desktopUrl` (gateway_base.js's desktopBase) */
export declare function callRpcHttp(
    desktopUrl: string | URL,
    moduleId: string,
    method: string,
    args: unknown[] | Record<string, unknown> | undefined,
    options: CallOptions & {
        encodeMsg: (type: string, value: unknown) => Uint8Array
        decodeMsg: (type: string, bytes: Uint8Array, ref: string) => unknown
        params?: { name: string; kind?: string; annotation?: string | null }[]
        isMsgType?: (type: string) => boolean
        fetch?: typeof fetch
    },
): Promise<unknown>
