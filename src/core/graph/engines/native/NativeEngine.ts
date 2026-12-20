import type { GraphCycle } from 'src/core/graph/ast/cycle/types';
import type { Graph } from '../../ast/Graph';
import type { GraphNode } from '../../ast/GraphNode';
import { BaseEngine, type EngineTypes } from '../core/types/BaseEngine';
import type { EngineCapabilities } from '../core/types/EngineCapabilities';
import type { NativeSnapshot } from './NativeSnapshot';
import { NativeState } from './NativeState';
import { RustWrapper } from './RustWrapper';

interface NativeEngineTypes extends EngineTypes {
    Snapshot: NativeSnapshot;
    State: NativeState;
}

export class NativeEngine extends BaseEngine<NativeEngineTypes> {
    public override readonly capabilities: EngineCapabilities = {
        canWriteAndClear: false,
        canWriteAfterRead: false,
        supportDualHeads: false,
        bulkRender: false,
        batchUpdate: false,
        supportCycles: true,
        supportPathes: false,
        supportDebugNodes: false,
    };

    protected readonly state: NativeState;

    private readonly wrapper: RustWrapper;

    public constructor() {
        super();
        this.wrapper = new RustWrapper();
        this.wrapper.init();
        this.state = new NativeState(this.wrapper);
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

    public updateNodeState(_graph: Graph, node: GraphNode): void {
        this.wrapper.updateNodeState(node);
    }

    public setNodeBreakpoint(nodeIdx: number, isBreakpoint: boolean): void {
        this.wrapper.setNodeBreakpoint(nodeIdx, isBreakpoint);
    }
}
