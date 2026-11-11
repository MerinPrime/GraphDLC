export interface EngineCapabilities {
    readonly canWriteAndClear: boolean;
    readonly bulkRender: boolean;
    readonly supportCycles: boolean;
    readonly supportPathes: boolean;
    readonly supportDebugNodes: boolean;
}
