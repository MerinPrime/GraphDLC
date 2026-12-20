import { CycleHeadType } from 'src/core/graph/ast/cycle/types';
import { removeWithSwap } from 'src/core/utils/removeWithSwap';
import type { Graph } from '../../ast/Graph';
import type { GraphNode } from '../../ast/GraphNode';
import { NodeSignal } from '../core/NodeSignal';
import { NodeType, NodeTypes } from '../core/NodeType';
import type { RawGraphState, RawNodeState } from './RawState';

const STATE_LUT = new Uint8Array(1024);
(() => {
    for (let t = 0; t < 16; t++) {
        for (let sig = 0; sig < 4; sig++) {
            for (let sc = 0; sc < 16; sc++) {
                const idx = (t << 6) | (sig << 4) | sc;
                let out: number = NodeSignal.NONE;
                switch (t) {
                    case NodeType.PATH:
                    case NodeType.BLOCKER:
                    case NodeType.DETECTOR:
                    case NodeType.DIRECTIONAL_BUTTON:
                        out = sc > 0 ? NodeSignal.ACTIVE : NodeSignal.NONE;
                        break;
                    case NodeType.SOURCE:
                        out = NodeSignal.ACTIVE;
                        break;
                    case NodeType.DELAY:
                        if (sig === NodeSignal.PENDING) {
                            out = NodeSignal.ACTIVE;
                        } else if (sc > 0) {
                            out =
                                sig === NodeSignal.NONE
                                    ? NodeSignal.PENDING
                                    : NodeSignal.KEEP_SIGNAL;
                        } else {
                            out = NodeSignal.NONE;
                        }
                        break;
                    case NodeType.IMPULSE:
                        out =
                            sig === NodeSignal.NONE
                                ? NodeSignal.ACTIVE
                                : NodeSignal.PENDING;
                        break;
                    case NodeType.LOGIC_NOT:
                        out = sc === 0 ? NodeSignal.ACTIVE : NodeSignal.NONE;
                        break;
                    case NodeType.LOGIC_AND:
                        out = sc > 1 ? NodeSignal.ACTIVE : NodeSignal.NONE;
                        break;
                    case NodeType.LOGIC_XOR:
                        out =
                            (sc & 1) === 1
                                ? NodeSignal.ACTIVE
                                : NodeSignal.NONE;
                        break;
                    case NodeType.LATCH:
                        out =
                            sc > 1
                                ? NodeSignal.ACTIVE
                                : sc === 1
                                  ? NodeSignal.NONE
                                  : NodeSignal.KEEP_SIGNAL;
                        break;
                    case NodeType.FLIP_FLOP:
                        out =
                            sc > 0
                                ? sig === NodeSignal.ACTIVE
                                    ? NodeSignal.NONE
                                    : NodeSignal.ACTIVE
                                : NodeSignal.KEEP_SIGNAL;
                        break;
                    default:
                        out = NodeSignal.NONE;
                        break;
                }
                STATE_LUT[idx] = out;
            }
        }
    }
})();

export class RawGraphUpdater {
    private isBatching = false;
    private readonly pendingCalculateNodes = new Set<GraphNode>();

    public beginBatch(): void {
        this.isBatching = true;
        this.pendingCalculateNodes.clear();
    }

    public endBatch(state: RawGraphState): void {
        this.isBatching = false;
        for (const node of this.pendingCalculateNodes) {
            this.fullNodeStateCalculate(state, node);
        }
        this.pendingCalculateNodes.clear();
    }

    public fullNodeStateCalculate(state: RawGraphState, node: GraphNode) {
        const nodeState = state.getNode(node.nodeIdx);
        if (!nodeState) return;

        let signalsCount = 0;
        let blockedCount = 0;

        const isDetector = node.type === NodeType.DETECTOR;

        if (isDetector) {
            if (node.detectedLink) {
                const detectedState = state.getNode(node.detectedLink.nodeIdx);
                if (detectedState) {
                    signalsCount =
                        detectedState.signal !== NodeSignal.NONE ? 1 : 0;
                }
            }
        }

        for (const prev of node.backLinks) {
            const prevState = state.getNode(prev.nodeIdx);
            if (!prevState) continue;

            const isBypassedHead =
                prev.headType !== CycleHeadType.NONE &&
                prev.headType !== CycleHeadType.READ &&
                (prevState.links.length === 0 ||
                    (node.cycleRef === prev.cycleRef && node.isCycle));

            if (isBypassedHead) continue;

            if (prevState.lastSignal === NodeSignal.ACTIVE) {
                const isBlocker = prev.type === NodeType.BLOCKER;
                if (isBlocker && prev.blockedLink === node) {
                    blockedCount++;
                } else if (!isDetector) {
                    signalsCount++;
                }
            }
        }

        nodeState.signalsCount = signalsCount;
        nodeState.blockedCount = blockedCount;
        nodeState.isUpdated = true;
        this.markNodeAsChangedNonTemp(state, nodeState);
        this.markNodeAsChanged(state, nodeState);
    }

    public updateState(state: RawGraphState) {
        for (let i = 0; i < state.changedNodes.length; i++) {
            const nodeState = state.changedNodes[i];
            const isActive = nodeState.signal === NodeSignal.ACTIVE;
            const isChanged = nodeState.lastSignal !== nodeState.signal;
            const nodeType = nodeState.type;
            const isBlocker = nodeType === NodeType.BLOCKER;
            const isCycleHead =
                nodeState.headType !== CycleHeadType.NONE &&
                nodeState.headType !== CycleHeadType.READ;

            if (isCycleHead) {
                const shouldWrite =
                    isActive ||
                    (nodeState.headType === CycleHeadType.CLEAR &&
                        nodeState.blockedCount > 0);

                if (shouldWrite) {
                    const cycleIdx = nodeState.cycleIdx;
                    const cycleState =
                        cycleIdx !== null ? state.cycles[cycleIdx] : null;
                    if (cycleState) {
                        if (nodeState.deferHeadOp) {
                            state.deferredHeadOps.push(nodeState);
                        } else {
                            const cycleHeadType: CycleHeadType =
                                nodeState.headType;
                            switch (cycleHeadType) {
                                case CycleHeadType.WRITE:
                                    cycleState.writeBit(
                                        state.tick,
                                        nodeState.cycleOffset,
                                    );
                                    break;
                                case CycleHeadType.XOR_WRITE:
                                    cycleState.xorBit(
                                        state.tick,
                                        nodeState.cycleOffset,
                                    );
                                    break;
                                case CycleHeadType.CLEAR:
                                    cycleState.clearBit(
                                        state.tick,
                                        nodeState.cycleOffset,
                                    );
                                    break;
                            }
                        }
                        this.markNodeAsChanged(state, nodeState);
                    }
                }

                if (
                    nodeState.links.length === 0 &&
                    nodeState.detectorLinks.length === 0
                ) {
                    continue;
                }
            }

            if (isChanged) {
                const delta = isActive ? 1 : -1;
                const isDelayed =
                    (nodeType === NodeType.DELAY &&
                        nodeState.signal === NodeSignal.PENDING) ||
                    (!isActive && nodeState.lastSignal === NodeSignal.PENDING);

                const linkedNodes = nodeState.links;
                const detectorNodes = nodeState.detectorLinks;

                if (!isDelayed) {
                    const linksLen = linkedNodes.length;
                    if (linksLen === 1) {
                        const edgeState = linkedNodes[0];
                        if (
                            isBlocker &&
                            nodeState.blockedIdx === edgeState.nodeIdx
                        ) {
                            edgeState.blockedCount += delta;
                        } else {
                            edgeState.signalsCount += delta;
                        }
                        this.markNodeAsChanged(state, edgeState);
                    } else if (linksLen !== 0) {
                        for (let j = 0; j < linksLen; j++) {
                            const edgeState = linkedNodes[j];

                            if (
                                isBlocker &&
                                nodeState.blockedIdx === edgeState.nodeIdx
                            ) {
                                edgeState.blockedCount += delta;
                            } else {
                                edgeState.signalsCount += delta;
                            }
                            this.markNodeAsChanged(state, edgeState);
                        }
                    }
                }

                for (let i = 0; i < detectorNodes.length; i++) {
                    const detectorState = detectorNodes[i];

                    detectorState.signalsCount =
                        nodeState.signal !== NodeSignal.NONE ? 1 : 0;
                    this.markNodeAsChanged(state, detectorState);
                }

                nodeState.lastSignal = nodeState.signal;
            }

            if (
                nodeState.isUpdated ||
                (isChanged && nodeState.isAdditionalUpdate) ||
                (state.tick === 0 && nodeState.isEntryPoint) ||
                (nodeState.signal !== NodeSignal.NONE &&
                    nodeState.signalsCount === 0 &&
                    (nodeType === NodeType.BUTTON ||
                        nodeType === NodeType.DIRECTIONAL_BUTTON)) ||
                (nodeState.signalsCount > 0 &&
                    (nodeType === NodeType.RANDOM ||
                        nodeState.headType === CycleHeadType.READ))
            ) {
                nodeState.isUpdated = false;
                this.markNodeAsChanged(state, nodeState);
            }
        }

        const temp = state.changedNodes;
        state.changedNodes = state.tempChangedNodes;
        state.tempChangedNodes = temp;

        for (let i = 0; i < state.changedNodes.length; i++) {
            const nodeState = state.changedNodes[i];
            nodeState.isChanged = false;

            if (nodeState.blockedCount > 0) {
                if (nodeState.signal !== NodeSignal.NONE) {
                    nodeState.signal = NodeSignal.NONE;
                    state.makeDirtyChunk(nodeState.chunkIdx);
                }
            } else {
                const signal = this.updateNodeSignal(state, nodeState);
                if (signal !== NodeSignal.KEEP_SIGNAL) {
                    nodeState.signal = signal;
                    state.makeDirtyChunk(nodeState.chunkIdx);
                }
            }
        }

        if (state.deferredHeadOps.length > 0) {
            const ops = state.deferredHeadOps;
            for (let i = 0; i < ops.length; i++) {
                const headState = ops[i];
                const cycleIdx = headState.cycleIdx;
                if (cycleIdx === null) continue;
                const cycleState = state.cycles[cycleIdx];
                if (!cycleState) continue;
                if (headState.headType === CycleHeadType.WRITE) {
                    cycleState.writeBit(state.tick, headState.cycleOffset);
                } else if (headState.headType === CycleHeadType.XOR_WRITE) {
                    cycleState.xorBit(state.tick, headState.cycleOffset);
                }
            }
            for (let i = 0; i < ops.length; i++) {
                const headState = ops[i];
                if (headState.headType !== CycleHeadType.CLEAR) continue;
                const cycleIdx = headState.cycleIdx;
                if (cycleIdx === null) continue;
                const cycleState = state.cycles[cycleIdx];
                if (!cycleState) continue;
                cycleState.clearBit(state.tick, headState.cycleOffset);
            }
            ops.length = 0;
        }

        for (let i = 0; i < state.breakPoints.length; i++) {
            const nodeState = state.getNode(state.breakPoints[i]);
            if (
                nodeState.signal === NodeSignal.ACTIVE &&
                nodeState.lastSignal === NodeSignal.NONE
            ) {
                state.breakPoint = true;
                state.breakPointNode = nodeState.nodeIdx;
                break;
            }
        }

        state.tempChangedNodes.length = 0;
        state.tick += 1;
    }

    public markNodeAsChangedNonTemp(
        state: RawGraphState,
        nodeState: RawNodeState,
    ) {
        state.changedNodes.push(nodeState);
    }

    public markNodeAsChanged(state: RawGraphState, nodeState: RawNodeState) {
        if (nodeState.isChanged) return;
        nodeState.isChanged = true;
        state.tempChangedNodes.push(nodeState);
    }

    private updateNodeSignal(
        state: RawGraphState,
        nodeState: RawNodeState,
    ): NodeSignal {
        if (nodeState.headType === CycleHeadType.READ) {
            const sc = nodeState.signalsCount;
            if (sc > 1) return NodeSignal.ACTIVE;
            if (sc === 0) return NodeSignal.NONE;

            const cycleIdx = nodeState.cycleIdx;
            if (cycleIdx === null) return NodeSignal.KEEP_SIGNAL;

            const cycleState = state.cycles[cycleIdx];
            if (!cycleState) return NodeSignal.KEEP_SIGNAL;

            return cycleState.getBit(state.tick, nodeState.cycleOffset)
                ? NodeSignal.ACTIVE
                : NodeSignal.NONE;
        }
        const t = nodeState.type;
        if (t === NodeType.RANDOM) {
            return nodeState.signalsCount > 0 &&
                randomBool(state.seed, nodeState.posHash, state.tick)
                ? NodeSignal.ACTIVE
                : NodeSignal.NONE;
        }
        const rawSc = nodeState.signalsCount;
        const sc = rawSc < 16 ? rawSc : 2 + (rawSc & 1);
        return STATE_LUT[(t << 6) | (nodeState.signal << 4) | sc];
    }

    public updateNodeState(
        _graph: Graph,
        state: RawGraphState,
        node: GraphNode,
    ) {
        const nodeState = state.getNode(node.nodeIdx);

        nodeState.chunkIdx = node.chunkIdx;
        const localIdx = (node.localY << 4) | node.localX;
        state.ensureChunkCapacity(node.chunkIdx + 1);
        const chunk = state.getChunk(node.chunkIdx);
        if (chunk) {
            chunk.nodes[localIdx] =
                node.type === NodeType.EMPTY ? 0xffffffff : node.nodeIdx;
        }
        nodeState.posHash = node.posHash;
        nodeState.type = node.type;

        const links = nodeState.links;
        const detectorLinks = nodeState.detectorLinks;
        links.length = 0;
        detectorLinks.length = 0;

        const nodeLinks = node.links;
        const isBlocker = node.type === NodeType.BLOCKER;
        const cycleRef = node.cycleRef;
        const isWriteOrClearHead =
            cycleRef !== null &&
            node.headType !== CycleHeadType.NONE &&
            node.headType !== CycleHeadType.READ;
        for (let i = 0; i < nodeLinks.length; i++) {
            const linkedNode = nodeLinks[i];
            if (
                isWriteOrClearHead &&
                linkedNode.cycleRef === cycleRef &&
                linkedNode.isCycle
            ) {
                continue;
            }
            if (linkedNode.type !== NodeType.DETECTOR || isBlocker) {
                links.push(state.getNode(linkedNode.nodeIdx));
            }
            if (
                linkedNode.type === NodeType.DETECTOR &&
                linkedNode.detectedLink?.nodeIdx === nodeState.nodeIdx
            ) {
                detectorLinks.push(state.getNode(linkedNode.nodeIdx));
            }
        }

        nodeState.isEntryPoint = NodeTypes.isEntryPoint(nodeState.type);
        nodeState.isAdditionalUpdate = NodeTypes.isAdditionalUpdate(
            nodeState.type,
        );
        if (node.cycleRef) {
            nodeState.cycleIdx = node.cycleRef.index;
            nodeState.headType = node.headType;
            nodeState.cycleOffset = node.cycleOffset;
            let defer = false;
            if (
                node.headType !== CycleHeadType.NONE &&
                node.headType !== CycleHeadType.READ
            ) {
                const heads = node.cycleRef.heads;
                const offset = node.cycleOffset;
                for (let i = 0; i < heads.length; i++) {
                    const other = heads[i];
                    if (
                        other.headType === CycleHeadType.READ &&
                        other.cycleOffset === offset
                    ) {
                        defer = true;
                        break;
                    }
                }
            }
            nodeState.deferHeadOp = defer;
        } else {
            nodeState.cycleIdx = null;
            nodeState.headType = CycleHeadType.NONE;
            nodeState.cycleOffset = 0;
            nodeState.deferHeadOp = false;
        }

        nodeState.blockedIdx = node.blockedLink
            ? node.blockedLink.nodeIdx
            : null;

        if (this.isBatching) {
            this.pendingCalculateNodes.add(node);
            for (let i = 0; i < nodeLinks.length; i++) {
                this.pendingCalculateNodes.add(nodeLinks[i]);
            }
            return;
        }

        this.fullNodeStateCalculate(state, node);
        for (let i = 0; i < nodeLinks.length; i++) {
            const link = nodeLinks[i];
            if (link === node) continue;
            let duplicate = false;
            for (let j = 0; j < i; j++) {
                if (nodeLinks[j] === link) {
                    duplicate = true;
                    break;
                }
            }
            if (!duplicate) {
                this.fullNodeStateCalculate(state, link);
            }
        }
    }

    public setNodeBreakpoint(
        state: RawGraphState,
        nodeIdx: number,
        isBreakpoint: boolean,
    ) {
        const nodeState = state.getNode(nodeIdx);
        if (nodeState.isBreakpoint === isBreakpoint) return;
        nodeState.isBreakpoint = isBreakpoint;
        removeWithSwap(state.breakPoints, nodeIdx);
        if (isBreakpoint) {
            state.breakPoints.push(nodeIdx);
        }
    }
}

function randomBool(seed: number, cellId: number, tick: number): boolean {
    let x = seed ^ Math.imul(cellId, 0x9e3779b9) ^ Math.imul(tick, 0x85ebca6b);

    x ^= x >>> 16;
    x = Math.imul(x, 0x21f0aaad);
    x ^= x >>> 15;
    x = Math.imul(x, 0x735a2d97);
    x ^= x >>> 15;

    return x >>> 31 !== 0;
}
