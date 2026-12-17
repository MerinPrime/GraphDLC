import { startSchedulers } from 'src/core/task/AsyncScheduler';
import type { Graph } from './Graph';
import type { GraphNode } from './GraphNode';

export class NodeStateUpdater {
    private loading = false;
    private batchDepth = 0;

    private readonly pendingNodes = new Set<GraphNode>();
    private readonly pendingBreakpoints = new Set<GraphNode>();
    private maxNodeIdx = -1;

    public constructor(private readonly graph: Graph) {}

    public get isLoading(): boolean {
        return this.loading;
    }

    public get isBatching(): boolean {
        return this.batchDepth > 0;
    }

    public beginLoading(): void {
        this.loading = true;

        this.pendingNodes.clear();
        this.pendingBreakpoints.clear();
        this.maxNodeIdx = -1;
    }

    public endLoading(): void {
        this.loading = false;
        this.flushPending();
        setTimeout(() => startSchedulers(), 1000);
    }

    public beginBatch(): void {
        this.batchDepth++;
    }

    public endBatch(): void {
        if (this.batchDepth === 0) return;
        this.batchDepth--;
        if (this.batchDepth === 0 && !this.loading) {
            this.flushPending();
        }
    }

    private flushPending(): void {
        const engine = this.graph.engine;

        if (this.maxNodeIdx !== -1) {
            engine.ensureNodeCapacity(this.maxNodeIdx + 1);
        }

        const useBatch =
            engine.capabilities.batchUpdate &&
            engine.beginBatchUpdate &&
            engine.endBatchUpdate;

        if (useBatch) engine.beginBatchUpdate?.();
        try {
            for (const node of this.pendingNodes) {
                engine.updateNodeState(this.graph, node);
            }
        } finally {
            if (useBatch) engine.endBatchUpdate?.();
        }

        for (const node of this.pendingBreakpoints) {
            engine.setNodeBreakpoint(node.nodeIdx, node.isBreakpoint);
        }

        this.pendingNodes.clear();
        this.pendingBreakpoints.clear();
        this.maxNodeIdx = -1;

        this.graph.pathManager.scheduleFlush();
    }

    public update(node: GraphNode): void {
        if (!this.loading && this.batchDepth === 0) {
            this.graph.engine.ensureNodeCapacity(node.nodeIdx + 1);
            this.graph.engine.updateNodeState(this.graph, node);
            return;
        }

        this.pendingNodes.add(node);
        this.maxNodeIdx = Math.max(this.maxNodeIdx, node.nodeIdx);
    }

    public updateBreakpoint(node: GraphNode): void {
        if (!this.loading && this.batchDepth === 0) {
            this.graph.engine.ensureNodeCapacity(node.nodeIdx + 1);
            this.graph.engine.setNodeBreakpoint(
                node.nodeIdx,
                node.isBreakpoint,
            );
            return;
        }

        this.pendingBreakpoints.add(node);
        this.maxNodeIdx = Math.max(this.maxNodeIdx, node.nodeIdx);
    }
}
