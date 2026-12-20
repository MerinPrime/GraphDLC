import type { GraphCycle } from 'src/core/graph/ast/cycle/types';
import type { GraphPath } from 'src/core/graph/ast/path/types';
import type { Graph } from '../../ast/Graph';
import type { GraphNode } from '../../ast/GraphNode';
import type { ActiveNodesDebugData } from '../core/types/ActiveNodesDebug';
import { BaseEngine, type EngineTypes } from '../core/types/BaseEngine';
import type { EngineCapabilities } from '../core/types/EngineCapabilities';
import type { NativeExpSnapshot } from './NativeExpSnapshot';
import { NativeExpState } from './NativeExpState';
import { RustExpWrapper } from './RustExpWrapper';

interface NativeExpEngineTypes extends EngineTypes {
    Snapshot: NativeExpSnapshot;
    State: NativeExpState;
}

export class NativeExpEngine extends BaseEngine<NativeExpEngineTypes> {
    public override readonly capabilities: EngineCapabilities;

    protected readonly state: NativeExpState;

    private readonly wrapper: RustExpWrapper;

    public constructor(enablePathes: boolean = true) {
        super();
        this.capabilities = {
            canWriteAndClear: true,
            canWriteAfterRead: true,
            supportDualHeads: true,
            bulkRender: true,
            batchUpdate: false,
            supportCycles: true,
            supportPathes: enablePathes,
            supportDebugNodes: true,
        };
        this.wrapper = new RustExpWrapper();
        this.wrapper.init();
        this.state = new NativeExpState(this.wrapper);
    }

    protected runTickInternal(): boolean {
        return this.wrapper.runTick();
    }

    protected runManyTicksInternal(ticksCount: number): boolean {
        return this.wrapper.runManyTicks(ticksCount);
    }

    public addCycle(cycle: GraphCycle): void {
        this.wrapper.onCycleBuild(cycle);
    }

    public removeCycle(cycle: GraphCycle): void {
        this.wrapper.onCycleDismantle(cycle);
    }

    public override addPath(path: GraphPath): void {
        this.wrapper.onPathBuild(path);
    }

    public override removePath(path: GraphPath): void {
        this.wrapper.onPathDismantle(path);
    }

    public updateNodeState(_graph: Graph, node: GraphNode): void {
        this.wrapper.updateNodeState(node);
    }

    public setNodeBreakpoint(nodeIdx: number, isBreakpoint: boolean): void {
        this.wrapper.setNodeBreakpoint(nodeIdx, isBreakpoint);
    }

    public override fillNodeSignalsBulk(nodeIndices: Uint32Array): Uint8Array {
        return this.wrapper.fillNodeSignalsBulk(nodeIndices);
    }

    public override fillChunksSignalsBulk(
        chunkIndices: Uint32Array | number[],
    ): Uint8Array {
        return this.wrapper.fillChunksSignalsBulk(chunkIndices);
    }

    public override markCyclesDirtyBulk(): void {
        this.wrapper.markCyclesDirtyBulk();
    }

    public override setDebugNodesState(newState: boolean): void {
        this.useDebugNodes = newState;
        this.wrapper.setDebugNodesState(newState);
    }

    public override getDebugData(): ActiveNodesDebugData {
        return this.wrapper.getDebugData();
    }

    public override resetDebugData(): void {
        this.wrapper.resetDebugData();
    }

    public override getActiveNodeIndices(): Uint32Array {
        return this.wrapper.getActiveNodeIndices();
    }

    public override getActiveNodeFlags(): Uint8Array {
        return this.wrapper.getActiveNodeFlags();
    }
}
