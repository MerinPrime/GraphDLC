import { startSchedulers } from 'src/core/task/AsyncScheduler';
import type { Graph } from './Graph';
import type { GraphNode } from './GraphNode';

export class NodeStateUpdater {
    private loading = false;

    private readonly pendingNodes = new Set<GraphNode>();
    private readonly pendingBreakpoints = new Set<GraphNode>();
    private maxNodeIdx = -1;

    public constructor(private readonly graph: Graph) {}

    public get isLoading(): boolean {
        return this.loading;
    }

    public beginLoading(): void {
        this.loading = true;

        this.pendingNodes.clear();
        this.maxNodeIdx = -1;
    }

    public endLoading(): void {
        this.loading = false;

        if (this.maxNodeIdx !== -1) {
            this.graph.engine.ensureNodeCapacity(this.maxNodeIdx + 1);
        }

        const engine = this.graph.engine;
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
            this.graph.engine.setNodeBreakpoint(
                node.nodeIdx,
                node.isBreakpoint,
            );
        }

        this.pendingNodes.clear();
        this.pendingBreakpoints.clear();
        this.maxNodeIdx = -1;

        this.graph.pathManager.scheduleFlush();
        setTimeout(() => startSchedulers(), 1000);
    }

    public update(node: GraphNode): void {
        if (!this.loading) {
            this.graph.engine.ensureNodeCapacity(node.nodeIdx + 1);
            this.graph.engine.updateNodeState(this.graph, node);
            return;
        }

        this.pendingNodes.add(node);
        this.maxNodeIdx = Math.max(this.maxNodeIdx, node.nodeIdx);
    }

    public updateBreakpoint(node: GraphNode): void {
        if (!this.loading) {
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
