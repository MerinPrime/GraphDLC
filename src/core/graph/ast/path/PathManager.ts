import type { Chunk } from '@logic-arrows/game-logic/chunk';
import { CycleHeadType, type GraphCycle } from 'src/core/graph/ast/cycle/types';
import { AsyncScheduler } from 'src/core/task/AsyncScheduler';
import { NodeType } from '../../engines/core/NodeType';
import type { Graph } from '../Graph';
import type { GraphNode } from '../GraphNode';
import type { IGraphListener } from '../IGraphListener';
import { PathSearchTask } from './PathSearchTask';
import type { GraphPath, PathTarget } from './types';

const MIN_PATH_NODES = 3;
const MAX_PATH_DISTANCE = 1000;
const TASK_BUDGET_MS = 16;

export class PathManager implements IGraphListener {
    private readonly scheduler: AsyncScheduler;
    private activeTask: PathSearchTask | null = null;

    private readonly paths = new Map<number, GraphPath>();
    private readonly sourcePaths = new Map<GraphNode, GraphPath[]>();
    private readonly dirtyNodes = new Set<GraphNode>();
    private flushQueued = false;
    private nextPathId = 1;

    private readonly scratchNodes: GraphNode[] = [];
    private readonly scratchSplitters: GraphNode[] = [];
    private readonly scratchTargets: PathTarget[] = [];
    private readonly scratchQueue: GraphNode[] = [];

    private visitedEpoch: Uint32Array = new Uint32Array(1024);
    private processedEpoch: Uint32Array = new Uint32Array(1024);
    private nodeDists: Uint16Array = new Uint16Array(1024);
    private currentEpoch = 0;
    private currentFlushEpoch = 0;

    public constructor(
        private readonly graph: Graph,
        getBudget: () => number = () => TASK_BUDGET_MS,
    ) {
        this.scheduler = new AsyncScheduler(getBudget);
    }

    private ensureCapacity(nodeIdx: number): void {
        if (nodeIdx >= this.visitedEpoch.length) {
            const newCap = Math.max(nodeIdx + 1, this.visitedEpoch.length * 2);
            const newVisited = new Uint32Array(newCap);
            newVisited.set(this.visitedEpoch);
            this.visitedEpoch = newVisited;

            const newProcessed = new Uint32Array(newCap);
            newProcessed.set(this.processedEpoch);
            this.processedEpoch = newProcessed;

            const newDists = new Uint16Array(newCap);
            newDists.set(this.nodeDists);
            this.nodeDists = newDists;
        }
    }

    public getPaths(): readonly GraphPath[] {
        return Array.from(this.paths.values());
    }

    public getPath(id: number): GraphPath | undefined {
        return this.paths.get(id);
    }

    public getInputNode(node: GraphNode): GraphNode | null {
        if (node.type === NodeType.DETECTOR) {
            return node.detectedLink;
        }
        return node.backLinks.length === 1 ? node.backLinks[0] : null;
    }

    public isPathCandidate(node: GraphNode): boolean {
        if (node.path !== null) return false;
        if (this.sourcePaths.has(node)) return false;
        if (node.type !== NodeType.PATH && node.type !== NodeType.DETECTOR) {
            return false;
        }
        if (node.cycle !== null) return false;
        if (node.isBreakpoint) return false;

        const b = this.getInputNode(node);
        if (
            !b ||
            b.type === NodeType.EMPTY ||
            b.path !== null ||
            (b.cycle !== null && b.cycle.headType !== CycleHeadType.READ)
        ) {
            return false;
        }

        for (let i = 0; i < node.backLinks.length; i++) {
            const back = node.backLinks[i];
            if (back.type === NodeType.BLOCKER && back.blockedLink === node) {
                return false;
            }
        }

        return true;
    }

    public dismantlePathsForNode(node: GraphNode): void {
        if (node.path !== null) {
            this.dismantlePath(node.path.ref);
        }
        const sourced = this.sourcePaths.get(node);
        if (sourced !== undefined && sourced.length > 0) {
            const copy = sourced.slice();
            for (let i = 0; i < copy.length; i++) {
                this.dismantlePath(copy[i]);
            }
        }
    }

    public markNodeDirty(node: GraphNode): void {
        this.dirtyNodes.add(node);

        if (this.graph.updater.isLoading) {
            return;
        }

        if (this.paths.size > 0) {
            this.dismantlePathsForNode(node);

            for (let i = 0; i < node.links.length; i++) {
                const link = node.links[i];
                this.dirtyNodes.add(link);
                this.dismantlePathsForNode(link);
            }

            for (let i = 0; i < node.backLinks.length; i++) {
                const back = node.backLinks[i];
                this.dirtyNodes.add(back);
                if (back.path !== null) {
                    this.dismantlePath(back.path.ref);
                }
            }
        }

        this.scheduleFlush();
    }

    public dismantlePath(path: GraphPath): void {
        if (!this.paths.has(path.index)) return;

        this.paths.delete(path.index);
        const sourced = this.sourcePaths.get(path.sourceNode);
        if (sourced !== undefined) {
            const idx = sourced.indexOf(path);
            if (idx !== -1) {
                sourced.splice(idx, 1);
            }
            if (sourced.length === 0) {
                this.sourcePaths.delete(path.sourceNode);
            }
        }

        this.graph.removePath(path);

        for (let i = 0; i < path.nodes.length; i++) {
            const n = path.nodes[i];
            n.path = null;
            this.dirtyNodes.add(n);
        }

        if (path.sourceNode.type !== NodeType.EMPTY) {
            this.dirtyNodes.add(path.sourceNode);
        }

        for (let i = 0; i < path.targets.length; i++) {
            const t = path.targets[i].node;
            if (t.type !== NodeType.EMPTY) {
                this.dirtyNodes.add(t);
            }
        }

        this.scheduleFlush();
    }

    private getOrCreateTask(): PathSearchTask {
        if (this.activeTask === null) {
            this.activeTask = new PathSearchTask(
                (node) => this.processNode(node),
                () => {
                    this.activeTask = null;
                },
            );
            this.scheduler.schedule(this.activeTask, () => {}, this);
        }
        return this.activeTask;
    }

    public hasPendingWork(): boolean {
        return (
            this.dirtyNodes.size > 0 ||
            this.activeTask !== null ||
            this.flushQueued
        );
    }

    public scheduleFlush(): void {
        if (this.flushQueued) return;
        this.flushQueued = true;
        queueMicrotask(() => this.flush());
    }

    public flush(): void {
        this.flushQueued = false;
        if (this.dirtyNodes.size === 0) return;

        this.ensureCapacity(this.graph.getNodes().length);
        this.currentFlushEpoch++;

        const task = this.getOrCreateTask();
        task.pushNodes(this.dirtyNodes);
        this.dirtyNodes.clear();

        this.scheduler.schedule(this.activeTask!, () => {}, this);
    }

    public flushSync(): void {
        this.flush();
        if (this.activeTask !== null) {
            this.scheduler.forceComplete(this);
        }
    }

    public processNode(node: GraphNode): void {
        this.ensureCapacity(node.nodeIdx);
        if (node.path !== null) return;
        if (this.processedEpoch[node.nodeIdx] === this.currentFlushEpoch)
            return;
        if (!this.isPathCandidate(node)) return;

        this.tryBuildPathFromNode(node, this.currentFlushEpoch);
    }

    private tryBuildPathFromNode(
        startNode: GraphNode,
        flushEpoch: number,
    ): void {
        let curr = startNode;
        const backEpoch = ++this.currentEpoch;

        while (true) {
            const input = this.getInputNode(curr);
            if (!input || !this.isPathCandidate(input)) {
                break;
            }
            if (this.visitedEpoch[curr.nodeIdx] === backEpoch) return;
            this.visitedEpoch[curr.nodeIdx] = backEpoch;
            this.processedEpoch[curr.nodeIdx] = flushEpoch;
            curr = input;
        }

        this.visitedEpoch[curr.nodeIdx] = backEpoch;
        this.processedEpoch[curr.nodeIdx] = flushEpoch;

        const sourceNode = this.getInputNode(curr);
        if (!sourceNode) return;
        if (sourceNode.type === NodeType.EMPTY) return;
        if (
            sourceNode.cycle !== null &&
            sourceNode.cycle.headType !== CycleHeadType.READ
        ) {
            return;
        }

        const entryNode = curr;
        if (entryNode.path !== null) return;

        this.scratchNodes.length = 0;
        this.scratchSplitters.length = 0;
        this.scratchTargets.length = 0;
        this.scratchQueue.length = 0;

        const queue = this.scratchQueue;
        const treeEpoch = ++this.currentEpoch;

        queue.push(entryNode);
        this.visitedEpoch[entryNode.nodeIdx] = treeEpoch;
        this.nodeDists[entryNode.nodeIdx] = 1;
        this.processedEpoch[entryNode.nodeIdx] = flushEpoch;

        let queueHead = 0;
        let hasCycle = false;
        while (queueHead < queue.length) {
            const n = queue[queueHead++];
            const dist = this.nodeDists[n.nodeIdx];

            this.scratchNodes.push(n);

            if (n.links.length > 1) {
                this.scratchSplitters.push(n);
            }

            for (let j = 0; j < n.links.length; j++) {
                const next = n.links[j];

                if (
                    next.type === NodeType.EMPTY ||
                    (next.type === NodeType.DETECTOR &&
                        this.getInputNode(next) !== n)
                ) {
                    continue;
                }

                if (
                    dist < MAX_PATH_DISTANCE &&
                    this.isPathCandidate(next) &&
                    this.getInputNode(next) === n
                ) {
                    if (
                        this.visitedEpoch[next.nodeIdx] === treeEpoch ||
                        next === sourceNode
                    ) {
                        hasCycle = true;
                        break;
                    }
                    this.visitedEpoch[next.nodeIdx] = treeEpoch;
                    this.nodeDists[next.nodeIdx] = dist + 1;
                    this.processedEpoch[next.nodeIdx] = flushEpoch;
                    queue.push(next);
                } else {
                    if (
                        next === sourceNode ||
                        this.visitedEpoch[next.nodeIdx] === treeEpoch
                    ) {
                        hasCycle = true;
                        break;
                    }
                    this.scratchTargets.push({ node: next, delay: dist });
                }
            }

            if (hasCycle) {
                break;
            }
        }

        if (hasCycle || this.scratchNodes.length < MIN_PATH_NODES) {
            return;
        }

        const pathId = this.nextPathId++;
        const pathNodes = this.scratchNodes.slice();
        const splitters = this.scratchSplitters.slice();
        const targets = this.scratchTargets.slice();

        const path: GraphPath = {
            index: pathId,
            sourceNode,
            nodes: pathNodes,
            splitters,
            targets,
        };

        for (let i = 0; i < pathNodes.length; i++) {
            const pNode = pathNodes[i];
            const isSplitter = pNode.links.length > 1;

            pNode.path = {
                ref: path,
                distanceFromSource: this.nodeDists[pNode.nodeIdx] || 1,
                isSplitter,
            };
        }

        this.paths.set(path.index, path);
        let sourced = this.sourcePaths.get(sourceNode);
        if (sourced === undefined) {
            sourced = [];
            this.sourcePaths.set(sourceNode, sourced);
        }
        sourced.push(path);
        this.graph.addPath(path);
    }

    public onLinkAdded(
        _graph: Graph,
        fromNode: GraphNode,
        toNode: GraphNode,
    ): void {
        this.markNodeDirty(fromNode);
        this.markNodeDirty(toNode);
    }

    public onLinkRemoved(
        _graph: Graph,
        fromNode: GraphNode,
        toNode: GraphNode,
    ): void {
        this.markNodeDirty(fromNode);
        this.markNodeDirty(toNode);
    }

    public onNodeTypeChanged(_graph: Graph, node: GraphNode): void {
        this.markNodeDirty(node);
    }

    public onCycleAdded(_graph: Graph, cycle: GraphCycle): void {
        const allNodes = [...cycle.nodes, ...cycle.extraNodes, ...cycle.heads];
        for (let i = 0; i < allNodes.length; i++) {
            const n = allNodes[i];
            this.dismantlePathsForNode(n);
            this.dirtyNodes.add(n);
            for (let j = 0; j < n.links.length; j++) {
                const link = n.links[j];
                this.dismantlePathsForNode(link);
                this.dirtyNodes.add(link);
            }
            for (let j = 0; j < n.backLinks.length; j++) {
                const back = n.backLinks[j];
                if (back.path !== null) {
                    this.dismantlePath(back.path.ref);
                }
                this.dirtyNodes.add(back);
            }
        }
        this.scheduleFlush();
    }

    public onCycleRemoved(_graph: Graph, cycle: GraphCycle): void {
        const allNodes = [...cycle.nodes, ...cycle.extraNodes, ...cycle.heads];
        for (let i = 0; i < allNodes.length; i++) {
            const n = allNodes[i];
            this.dirtyNodes.add(n);
            for (let j = 0; j < n.links.length; j++) {
                this.dirtyNodes.add(n.links[j]);
            }
            for (let j = 0; j < n.backLinks.length; j++) {
                this.dirtyNodes.add(n.backLinks[j]);
            }
        }
        this.scheduleFlush();
    }

    public onGraphClear(_graph: Graph): void {
        if (this.activeTask !== null) {
            this.activeTask.isCanceled = true;
            this.activeTask.clear();
            this.activeTask = null;
        }
        this.scheduler.clear();
        this.paths.clear();
        this.sourcePaths.clear();
        this.dirtyNodes.clear();
        this.flushQueued = false;
        this.nextPathId = 1;
    }

    public destroy(): void {
        this.onGraphClear(this.graph);
        this.scheduler.destroy();
    }

    public onChunkAdded(
        _graph: Graph,
        _chunk: Chunk,
        _chunkIdx: number,
    ): void {}
    public onNodeAdded(_graph: Graph, _node: GraphNode): void {}
}
