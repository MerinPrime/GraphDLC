export interface EngineCapabilities {
    readonly canWriteAndClear: boolean;
    readonly canWriteAfterRead: boolean;
    readonly supportDualHeads: boolean;
    readonly bulkRender: boolean;
    readonly batchUpdate: boolean;
    readonly supportCycles: boolean;
    readonly supportPathes: boolean;
    readonly supportDebugNodes: boolean;
}
