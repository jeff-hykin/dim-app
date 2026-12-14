// Types for hardware.js
export interface HardwareModel {
    /** the module's default USD, as text */
    usd: string
    /** the folder the USD names its files under ("files") */
    filesDir: string
    /** each file the USD names, by that name ("files/meshes/base.stl"), as bytes */
    files: Record<string, Uint8Array>
}
/** the files a USD's text names under `filesDir`, each once (relative to `from`, the naming file, when given) */
export declare function namedFiles(usd: string, filesDir: string, from?: string | null): string[]
/** a hardware module's default USD and the files it names, from the dimos gateway */
export declare function hardwareModel(
    name: string,
    options?: { origin?: string; href?: string; fetch?: typeof fetch },
): Promise<HardwareModel>
