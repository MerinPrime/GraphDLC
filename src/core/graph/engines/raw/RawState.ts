import { CycleHeadType, type GraphCycle } from 'src/core/graph/ast/cycle/types';
import type { GraphNode } from '../../ast/GraphNode';
import { NodeSignal } from '../core/NodeSignal';
import { NodeType } from '../core/NodeType';
import type { IState } from '../core/types/IState';
import { RawCycleState } from './RawCycleState';
import { RawCycleSnapshot, RawNodeSnapshot, RawSnapshot } from './RawSnapshot';

export class RawNodeState {
    public readonly nodeIdx: number;
    public posHash: number = 0;
    public chunkIdx: number = 0;

    public type: NodeType = NodeType.EMPTY;

    public links: RawNodeState[] = [];
    public detectorLinks: RawNodeState[] = [];

    public signal: NodeSignal = 0;
    public lastSignal: NodeSignal = 0;
    public signalsCount: number = 0;
    public blockedCount: number = 0;

    public isEntryPoint: boolean = false;
    public isAdditionalUpdate: boolean = false;
    public isBreakpoint: boolean = false;

    public cycleIdx: number | null = null;
    public headType: CycleHeadType = CycleHeadType.NONE;
    public cycleOffset: number = 0;
    public deferHeadOp: boolean = false;

    public isUpdated: boolean = false;
    public isChanged: boolean = false;
    public isTempChanged: boolean = false;

    public blockedIdx: number | null = null;
    public detectedIdx: number | null = null;

    public constructor(nodeIdx: number) {
        this.nodeIdx = nodeIdx;
    }
}

export class RawChunkState {
    public isDirty: boolean = false;
    public x: number = 0;
    public y: number = 0;
    public nodes: Uint32Array = new Uint32Array(256).fill(0xffffffff);

    public constructor(public readonly chunkIdx: number) {}
}

export class RawGraphState implements IState<RawSnapshot> {
    public changedNodes: RawNodeState[] = [];
    public tempChangedNodes: RawNodeState[] = [];
    public deferredHeadOps: RawNodeState[] = [];

    private nodes: RawNodeState[] = [];
    private chunks: RawChunkState[] = [];

    public renderSignals: Uint8Array = new Uint8Array(4096);
    public cycles: (RawCycleState | null)[] = [];

    public seed: number = 0;
    public tick: number = 0;

    public breakPoints: number[] = [];
    public breakPoint: boolean = false;
    public breakPointNode: number = 0;

    public clear() {
        this.changedNodes.length = 0;
        this.tempChangedNodes.length = 0;
        this.deferredHeadOps.length = 0;
        this.nodes.length = 0;
        this.chunks.length = 0;
        this.cycles.length = 0;
        this.tick = 0;
        this.breakPoints.length = 0;
        this.breakPoint = false;
        this.breakPointNode = 0;
        this.renderSignals.fill(0);
    }

    public setSeed(seed: number): void {
        this.seed = seed;
    }

    public getTick(): number {
        return this.tick;
    }

    public getNode(nodeIdx: number): RawNodeState {
        return this.nodes[nodeIdx];
    }

    public resetNodeSignal(node: GraphNode) {
        if (node.nodeIdx >= this.nodes.length) return;
        const nodeState = this.nodes[node.nodeIdx];
        nodeState.lastSignal = 0;
        nodeState.signal = 0;
    }

    public ensureNodeCapacity(nodesCount: number) {
        const start = this.nodes.length;
        if (start < nodesCount) {
            for (let i = start; i < nodesCount; i++) {
                this.nodes.push(new RawNodeState(i));
            }
        }
        if (this.renderSignals.length < nodesCount) {
            const newSignals = new Uint8Array(
                Math.max(nodesCount, this.renderSignals.length * 2),
            );
            newSignals.set(this.renderSignals);
            this.renderSignals = newSignals;
        }
    }

    public ensureChunkCapacity(chunksCount: number) {
        const start = this.chunks.length;
        if (start >= chunksCount) return;

        for (let i = start; i < chunksCount; i++) {
            this.chunks.push(new RawChunkState(i));
        }
    }

    public getChunk(chunkIdx: number): RawChunkState | undefined {
        return this.chunks[chunkIdx];
    }

    public reset() {
        this.tick = 0;
        this.changedNodes.length = 0;
        this.tempChangedNodes.length = 0;
        this.deferredHeadOps.length = 0;
        this.nodes.forEach((nodeState) => {
            if (nodeState.isEntryPoint) this.changedNodes.push(nodeState);
        });
        this.nodes.forEach((node) => {
            node.signal = 0;
            node.lastSignal = 0;
            node.signalsCount = 0;
            node.blockedCount = 0;
            node.isUpdated = false;
            node.isChanged = false;
            node.isTempChanged = false;
        });
        this.chunks.forEach((chunk) => {
            chunk.isDirty = true;
        });

        this.cycles.forEach((cycle) => {
            if (cycle) cycle.clear();
        });
        this.tick = 0;
    }

    public getNodeSignal(nodeIdx: number): NodeSignal {
        const nodeState = this.getNode(nodeIdx);
        const cycleIdx = nodeState.cycleIdx;
        if (cycleIdx !== null && nodeState.headType === CycleHeadType.NONE) {
            const cycleState = this.cycles[cycleIdx];
            if (!cycleState) return NodeSignal.NONE;
            const isActive = cycleState.getBit(
                this.tick,
                nodeState.cycleOffset,
            );
            if (isActive) return NodeSignal.ACTIVE;
            return NodeSignal.NONE;
        }
        if (nodeState.signal === NodeSignal.NONE) return NodeSignal.NONE;
        else if (nodeState.signal === NodeSignal.PENDING)
            return NodeSignal.PENDING;
        else return NodeSignal.ACTIVE;
    }

    public addCycle(cycle: GraphCycle) {
        if (this.cycles[cycle.index]) return;

        this.cycles[cycle.index] = new RawCycleState(
            cycle.index,
            cycle.nodes.length,
        );
    }

    public removeCycle(cycle: GraphCycle) {
        this.cycles[cycle.index] = null;
    }

    public makeSnapshot(): RawSnapshot {
        const snapshot = new RawSnapshot();

        snapshot.tick = this.tick;
        snapshot.breakPoint = this.breakPoint;
        snapshot.breakPointNode = this.breakPointNode;

        snapshot.nodes = this.nodes.map((nodeState, nodeIdx) => {
            const nodeSnapshot = new RawNodeSnapshot();
            nodeSnapshot.nodeIdx = nodeIdx;

            nodeSnapshot.signal = nodeState.signal;
            nodeSnapshot.lastSignal = nodeState.lastSignal;
            nodeSnapshot.signalsCount = nodeState.signalsCount;
            nodeSnapshot.blockedCount = nodeState.blockedCount;

            return nodeSnapshot;
        });

        snapshot.chunks = this.chunks.map((chunk) => chunk.chunkIdx);

        snapshot.changedNodes = this.changedNodes.map(
            (nodeState) => nodeState.nodeIdx,
        );

        snapshot.tempChangedNodes = this.tempChangedNodes.map(
            (nodeState) => nodeState.nodeIdx,
        );

        snapshot.cycles = this.cycles
            .map((cycleState, cycleIdx) => {
                if (cycleState === null || cycleState === undefined)
                    return null;

                const cycleSnapshot = new RawCycleSnapshot(
                    cycleIdx,
                    cycleState.length,
                );
                cycleSnapshot.state.set(cycleState.state);

                return cycleSnapshot;
            })
            .filter((cycle) => cycle !== null);

        return snapshot;
    }

    public loadSnapshot(snapshot: RawSnapshot) {
        this.tick = snapshot.tick;
        this.breakPoint = snapshot.breakPoint;
        this.breakPointNode = snapshot.breakPointNode;

        snapshot.nodes.forEach((nodeSnapshot) => {
            const nodeState = this.getNode(nodeSnapshot.nodeIdx);
            nodeState.signal = nodeSnapshot.signal;
            nodeState.lastSignal = nodeSnapshot.lastSignal;
            nodeState.signalsCount = nodeSnapshot.signalsCount;
            nodeState.blockedCount = nodeSnapshot.blockedCount;
        });

        snapshot.chunks.forEach((chunkIdx) => {
            this.makeDirtyChunk(chunkIdx);
        });

        const visitedChanged: Set<number> = new Set();
        const updatedNodes = this.changedNodes.filter(
            (nodeState) => nodeState.isUpdated,
        );
        this.changedNodes.forEach((nodeState) => {
            nodeState.isChanged = false;
        });
        this.changedNodes.length = 0;
        snapshot.changedNodes.forEach((nodeIdx) => {
            if (visitedChanged.has(nodeIdx)) return;
            visitedChanged.add(nodeIdx);
            this.markNodeChanged(this.getNode(nodeIdx));
        });
        updatedNodes.forEach((nodeState) => {
            if (visitedChanged.has(nodeState.nodeIdx)) return;
            visitedChanged.add(nodeState.nodeIdx);
            this.markNodeChanged(nodeState);
        });

        visitedChanged.clear();
        const updatedTempNodes = this.tempChangedNodes.filter(
            (nodeState) => nodeState.isUpdated,
        );
        this.tempChangedNodes.forEach((nodeState) => {
            nodeState.isTempChanged = false;
        });
        this.tempChangedNodes.length = 0;
        this.deferredHeadOps.length = 0;
        snapshot.tempChangedNodes.forEach((nodeIdx) => {
            if (visitedChanged.has(nodeIdx)) return;
            visitedChanged.add(nodeIdx);
            this.markNodeTempChanged(this.getNode(nodeIdx));
        });
        updatedTempNodes.forEach((nodeState) => {
            if (visitedChanged.has(nodeState.nodeIdx)) return;
            visitedChanged.add(nodeState.nodeIdx);
            this.markNodeTempChanged(nodeState);
        });

        snapshot.cycles.forEach((cycleSnapshot) => {
            const cycleState = this.cycles[cycleSnapshot.cycleIdx];
            if (!cycleState) return;
            if (cycleState.length !== cycleSnapshot.length) return;
            cycleState.state.set(cycleSnapshot.state);
        });

        return snapshot;
    }

    public markNodeChanged(nodeState: RawNodeState) {
        this.changedNodes.push(nodeState);
    }

    public markNodeTempChanged(nodeState: RawNodeState) {
        nodeState.isChanged = true;
        this.tempChangedNodes.push(nodeState);
    }

    public setNodeSignal(nodeIdx: number, signal: NodeSignal) {
        const nodeState = this.getNode(nodeIdx);
        if (!nodeState) return;

        const cycleIdx = nodeState.cycleIdx;
        if (cycleIdx !== null && nodeState.headType === CycleHeadType.NONE) {
            const cycleState = this.cycles[cycleIdx];
            if (!cycleState) return;
            if (signal === NodeSignal.NONE) {
                cycleState.clearBit(this.tick, nodeState.cycleOffset);
            } else {
                cycleState.writeBit(this.tick, nodeState.cycleOffset);
            }
        } else {
            nodeState.signal = signal;
            this.markNodeChanged(nodeState);
            if (!nodeState.isChanged) this.markNodeTempChanged(nodeState);
        }
        this.makeDirtyChunk(nodeState.chunkIdx);
    }

    public getBreakpoint(doReset: boolean = false): number | false {
        if (this.breakPoint) {
            this.breakPoint = !doReset;
            return this.breakPointNode;
        }
        return false;
    }

    public isChanged(): boolean {
        return this.changedNodes.length !== 0;
    }

    public makeDirtyChunk(chunkIdx: number) {
        this.chunks[chunkIdx].isDirty = true;
    }

    public getDirtyChunks(
        markUndirty: boolean = false,
    ): [...chunkIdx: number[]] {
        const dirtyChunks: number[] = [];
        this.chunks.forEach((chunk) => {
            if (chunk.isDirty) {
                if (markUndirty) chunk.isDirty = false;
                dirtyChunks.push(chunk.chunkIdx);
            }
        });
        return dirtyChunks;
    }

    public registerChunk(chunkIdx: number, x: number, y: number): void {
        this.ensureChunkCapacity(chunkIdx + 1);
        const chunk = this.chunks[chunkIdx];
        chunk.x = x;
        chunk.y = y;
    }

    public getDirtyChunksInViewport(
        markUndirty: boolean,
        minChunkX: number,
        minChunkY: number,
        maxChunkX: number,
        maxChunkY: number,
    ): number[] {
        const dirtyChunks: number[] = [];
        for (let i = 0; i < this.chunks.length; i++) {
            const chunk = this.chunks[i];
            if (!chunk) continue;
            if (
                chunk.x >= minChunkX &&
                chunk.x <= maxChunkX &&
                chunk.y >= minChunkY &&
                chunk.y <= maxChunkY
            ) {
                let isDirty = chunk.isDirty;
                const nodes = chunk.nodes;
                for (let j = 0; j < 256; j++) {
                    const nodeIdx = nodes[j];
                    if (nodeIdx === 0xffffffff) continue;
                    const currentSignal = this.getNodeSignal(nodeIdx);
                    if (currentSignal !== this.renderSignals[nodeIdx]) {
                        this.renderSignals[nodeIdx] = currentSignal;
                        isDirty = true;
                    }
                }
                if (isDirty) {
                    if (markUndirty) chunk.isDirty = false;
                    dirtyChunks.push(chunk.chunkIdx);
                }
            }
        }
        return dirtyChunks;
    }

    public makeUndirtyChunk(chunkIdx: number) {
        this.chunks[chunkIdx].isDirty = false;
    }

    public markAllChunksDirty() {
        this.chunks.forEach((chunk) => {
            chunk.isDirty = true;
        });
    }
}
