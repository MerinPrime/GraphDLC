import { CycleHeadType, type GraphCycle } from 'src/core/graph/ast/cycle/types';
import type { Graph } from '../../ast/Graph';
import type { GraphNode } from '../../ast/GraphNode';
import { NodeSignal } from '../core/NodeSignal';
import {
    ActiveNodeDebugFlags,
    type ActiveNodesDebugData,
    ActiveNodesDebugStorage,
} from '../core/types/ActiveNodesDebug';
import { BaseEngine, type EngineTypes } from '../core/types/BaseEngine';
import type { EngineCapabilities } from '../core/types/EngineCapabilities';
import type { RawSnapshot } from './RawSnapshot';
import { RawGraphState } from './RawState';
import { RawStateSynchronizer } from './RawStateSynchronizer';
import { RawGraphUpdater } from './RawUpdater';

interface RawEngineTypes extends EngineTypes {
    Snapshot: RawSnapshot;
    State: RawGraphState;
}

export class RawEngine extends BaseEngine<RawEngineTypes> {
    public override readonly capabilities: EngineCapabilities = {
        canWriteAndClear: false,
        canWriteAfterRead: false,
        supportDualHeads: true,
        bulkRender: true,
        batchUpdate: true,
        supportCycles: true,
        supportPathes: false,
        supportDebugNodes: true,
    };

    public readonly state = new RawGraphState();
    private readonly updater: RawGraphUpdater = new RawGraphUpdater();
    private readonly synchronizer: RawStateSynchronizer =
        new RawStateSynchronizer(this.updater);

    private readonly debugStorage: ActiveNodesDebugStorage =
        new ActiveNodesDebugStorage();
    private debugIndicesBuffer: Uint32Array = new Uint32Array(1024);
    private debugFlagsBuffer: Uint8Array = new Uint8Array(1024);
    private debugLastActiveCount: number = 0;

    private storeActiveNodesData(): void {
        const changedNodes = this.state.changedNodes;
        const activeCount = changedNodes.length;

        if (this.debugIndicesBuffer.length < activeCount) {
            const newCap = Math.max(
                activeCount,
                this.debugIndicesBuffer.length * 2,
            );
            this.debugIndicesBuffer = new Uint32Array(newCap);
            this.debugFlagsBuffer = new Uint8Array(newCap);
        }

        let changedCount = 0;
        let skippedCount = 0;
        let readHeadsCount = 0;
        let writeHeadsCount = 0;
        let clearHeadsCount = 0;
        let xorWriteHeadsCount = 0;

        for (let i = 0; i < activeCount; i++) {
            const nodeState = changedNodes[i];
            const nodeIdx = nodeState.nodeIdx;
            const signal = nodeState.signal;
            const lastSignal = nodeState.lastSignal;
            const isActive = signal === NodeSignal.ACTIVE;
            const isPending = signal === NodeSignal.PENDING;
            const isChanged = lastSignal !== signal;

            let flags = ActiveNodeDebugFlags.NONE;
            if (isChanged) {
                flags |= ActiveNodeDebugFlags.CHANGED;
                changedCount++;
            }
            if (isActive) {
                flags |= ActiveNodeDebugFlags.SIGNAL_ACTIVE;
            } else if (isPending) {
                flags |= ActiveNodeDebugFlags.SIGNAL_PENDING;
            }

            let isActiveHead = false;
            const headType = nodeState.headType;
            if (
                headType !== CycleHeadType.NONE &&
                headType !== CycleHeadType.READ
            ) {
                switch (headType) {
                    case CycleHeadType.WRITE:
                        if (isActive) {
                            flags |= ActiveNodeDebugFlags.CYCLE_WRITE;
                            writeHeadsCount++;
                            isActiveHead = true;
                        }
                        break;
                    case CycleHeadType.XOR_WRITE:
                        if (isActive) {
                            flags |= ActiveNodeDebugFlags.CYCLE_XOR;
                            xorWriteHeadsCount++;
                            isActiveHead = true;
                        }
                        break;
                    case CycleHeadType.CLEAR:
                        if (isActive || nodeState.blockedCount > 0) {
                            flags |= ActiveNodeDebugFlags.CYCLE_CLEAR;
                            clearHeadsCount++;
                            isActiveHead = true;
                        }
                        break;
                }
            }

            if (headType === CycleHeadType.READ) {
                flags |= ActiveNodeDebugFlags.CYCLE_READ;
                readHeadsCount++;
            }

            if (!isChanged && !isActiveHead) {
                flags |= ActiveNodeDebugFlags.SKIPPED;
                skippedCount++;
            }

            this.debugIndicesBuffer[i] = nodeIdx;
            this.debugFlagsBuffer[i] = flags;
        }

        this.debugLastActiveCount = activeCount;

        const stats = this.debugStorage;
        stats.ticksCount += 1;
        stats.totalActiveNodes += activeCount;
        stats.lastTickActiveNodes = activeCount;
        stats.maxActiveNodes = Math.max(stats.maxActiveNodes, activeCount);

        stats.totalChangedNodes += changedCount;
        stats.lastTickChangedNodes = changedCount;
        stats.maxChangedNodes = Math.max(stats.maxChangedNodes, changedCount);

        stats.totalSkippedNodes += skippedCount;
        stats.lastTickSkippedNodes = skippedCount;

        stats.totalReadHeads += readHeadsCount;
        stats.lastTickReadHeads = readHeadsCount;

        stats.totalWriteHeads += writeHeadsCount;
        stats.lastTickWriteHeads = writeHeadsCount;

        stats.totalClearHeads += clearHeadsCount;
        stats.lastTickClearHeads = clearHeadsCount;

        stats.totalXorWriteHeads += xorWriteHeadsCount;
        stats.lastTickXorWriteHeads = xorWriteHeadsCount;
    }

    protected override runTickInternal(): boolean {
        this.updater.updateState(this.state);
        if (this.useDebugNodes) {
            this.storeActiveNodesData();
        }
        return this.state.breakPoint;
    }

    protected override runManyTicksInternal(ticksCount: number): boolean {
        if (this.useDebugNodes) {
            for (let i = 0; i < ticksCount; i++) {
                this.updater.updateState(this.state);
                this.storeActiveNodesData();
                if (this.state.breakPoint) return true;
            }
            return false;
        }
        return super.runManyTicksInternal(ticksCount);
    }

    public override setDebugNodesState(newState: boolean): void {
        this.useDebugNodes = newState;
    }

    public override getDebugData(): ActiveNodesDebugData {
        return this.debugStorage.getSnapshot();
    }

    public override resetDebugData(): void {
        this.debugStorage.reset();
    }

    public override getActiveNodeIndices(): Uint32Array {
        return this.debugIndicesBuffer.subarray(0, this.debugLastActiveCount);
    }

    public override getActiveNodeFlags(): Uint8Array {
        return this.debugFlagsBuffer.subarray(0, this.debugLastActiveCount);
    }

    public override reset(): void {
        super.reset();
        this.resetDebugData();
        this.debugLastActiveCount = 0;
    }

    public override clear(): void {
        super.clear();
        this.resetDebugData();
        this.debugLastActiveCount = 0;
    }

    public addCycle(cycle: GraphCycle): void {
        this.synchronizer.onCycleBuild(this.state, cycle);
    }

    public removeCycle(cycle: GraphCycle): void {
        this.synchronizer.onCycleDismantle(this.state, cycle);
    }

    public updateNodeState(graph: Graph, node: GraphNode): void {
        this.updater.updateNodeState(graph, this.state, node);
    }

    public beginBatchUpdate(): void {
        this.updater.beginBatch();
    }

    public endBatchUpdate(): void {
        this.updater.endBatch(this.state);
    }

    public setNodeBreakpoint(nodeIdx: number, isBreakpoint: boolean): void {
        this.updater.setNodeBreakpoint(this.state, nodeIdx, isBreakpoint);
    }

    private bulkSignalsBuffer = new Uint8Array(1024);

    public override fillNodeSignalsBulk(nodeIndices: Uint32Array): Uint8Array {
        const count = nodeIndices.length;
        if (this.bulkSignalsBuffer.length < count) {
            this.bulkSignalsBuffer = new Uint8Array(
                Math.max(count, this.bulkSignalsBuffer.length * 2),
            );
        }
        const state = this.state;
        const out = this.bulkSignalsBuffer;
        for (let i = 0; i < count; i++) {
            const idx = nodeIndices[i];
            out[i] = idx === 0xffffffff ? 0 : state.getNodeSignal(idx);
        }
        return out.subarray(0, count);
    }

    public override fillChunksSignalsBulk(
        chunkIndices: Uint32Array | number[],
    ): Uint8Array {
        const count = chunkIndices.length;
        const totalArrows = count * 256;
        if (this.bulkSignalsBuffer.length < totalArrows) {
            this.bulkSignalsBuffer = new Uint8Array(
                Math.max(totalArrows, this.bulkSignalsBuffer.length * 2),
            );
        }
        const state = this.state;
        const out = this.bulkSignalsBuffer;
        let offset = 0;
        for (let i = 0; i < count; i++) {
            const chunkIdx = chunkIndices[i];
            const chunk = state.getChunk(chunkIdx);
            if (chunk) {
                const nodes = chunk.nodes;
                for (let j = 0; j < 256; j++) {
                    const nodeIdx = nodes[j];
                    out[offset++] =
                        nodeIdx === 0xffffffff
                            ? 0
                            : state.getNodeSignal(nodeIdx);
                }
            } else {
                for (let j = 0; j < 256; j++) {
                    out[offset++] = 0;
                }
            }
        }
        return this.bulkSignalsBuffer.subarray(0, totalArrows);
    }
}
