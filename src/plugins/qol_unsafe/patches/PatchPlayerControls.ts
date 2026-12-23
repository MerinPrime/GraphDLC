import type { KeyboardHandler } from '@logic-arrows/controls/keyboard-handler';
import type { Arrow } from '@logic-arrows/game-logic/arrow';
import type { Game } from '@logic-arrows/player/game';
import type { PlayerControls } from '@logic-arrows/player/player-controls';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { GraphNode } from 'src/core/graph/ast/GraphNode';
import { NodeType } from 'src/core/graph/engines/core/NodeType';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { HighlightPathData } from '../../connections/patches/types';
import type { IPatcher } from '../../Patcher';
import {
    modifierState,
    resetModifierState,
    syncModifierState,
} from './modifierState';

interface PrivatePlayerControls {
    readonly game: Game & { highlightPathData?: HighlightPathData | null };
    readonly keyboardHandler: KeyboardHandler;

    getArrowByMousePosition(): Arrow | undefined;
    resetPathData?(): void;
}

function isPathNode(node: GraphNode): boolean {
    return (
        node.type === NodeType.PATH ||
        node.type === NodeType.DETECTOR ||
        node.type === NodeType.DELAY
    );
}

function isPathLinkValid(
    next: GraphNode,
    curr: GraphNode,
    isBackward: boolean,
): boolean {
    if (!isPathNode(next)) {
        return false;
    }

    return isBackward
        ? curr.type !== NodeType.DETECTOR || curr.detectedLink === next
        : next.type !== NodeType.DETECTOR || next.detectedLink === curr;
}

function collectPathNodes(startNode: GraphNode): GraphNode[] {
    if (!isPathNode(startNode)) {
        return [];
    }

    const visited = new Set<GraphNode>([startNode]);
    const queue: GraphNode[] = [startNode];
    let head = 0;

    while (head < queue.length) {
        const curr = queue[head++];

        for (const prev of curr.backLinks) {
            if (isPathLinkValid(prev, curr, true) && !visited.has(prev)) {
                visited.add(prev);
                queue.push(prev);
            }
        }

        for (const next of curr.links) {
            if (isPathLinkValid(next, curr, false) && !visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }

    return queue;
}

function getPathNodesUnderCursor(
    controls: PrivatePlayerControls,
): { node: GraphNode; pathNodes: GraphNode[] } | null {
    const arrow = controls.getArrowByMousePosition();
    if (!arrow || arrow.astIndex == null) return null;

    const node = controls.game.gameMap.graph.getNode(arrow.astIndex);
    if (!node || node.type === NodeType.EMPTY) return null;

    const pathNodes = collectPathNodes(node);
    if (pathNodes.length === 0) return null;

    return { node, pathNodes };
}

export const PatchPlayerControls: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch(
        'PlayerControls',
        (_module: typeof PlayerControls) => {
            return class PlayerControls extends _module {
                private isPathSelectActive = false;
                private cleanupPathSelectListeners?: () => void;

                public constructor(...args: any[]) {
                    // @ts-expect-error
                    super(...args);

                    const _this = this as any as PrivatePlayerControls;
                    let justHandledClick = false;

                    const onMouseDown = (e: MouseEvent) => {
                        syncModifierState(e);
                        if (e.button !== 0) return;
                        if (!modifierState.ctrl || !modifierState.alt) return;

                        const result = getPathNodesUnderCursor(_this);
                        if (result) {
                            const selectedMap = _this.game.selectedMap;
                            if (
                                !e.shiftKey &&
                                !_this.keyboardHandler.getShiftPressed()
                            ) {
                                selectedMap.clear();
                            }

                            for (const pathNode of result.pathNodes) {
                                selectedMap.select(
                                    pathNode.globalX,
                                    pathNode.globalY,
                                );
                            }
                            selectedMap.updateSelectionFromCurrentSelection();
                            _this.game.screenUpdated = true;
                        }

                        justHandledClick = true;
                        e.stopImmediatePropagation();
                        e.stopPropagation();
                        e.preventDefault();
                    };

                    const onClick = (e: MouseEvent) => {
                        syncModifierState(e);
                        if (e.button !== 0 || !justHandledClick) return;
                        justHandledClick = false;
                        e.stopImmediatePropagation();
                        e.stopPropagation();
                        e.preventDefault();
                    };

                    // Register on window in capture phase so this runs before
                    // ConnectionsPlugin's document capture listener (which pins on Alt+click).
                    const modifierEvents = [
                        'keydown',
                        'keyup',
                        'mousemove',
                    ] as const;
                    for (const evt of modifierEvents) {
                        window.addEventListener(evt, syncModifierState, true);
                    }
                    window.addEventListener('blur', resetModifierState);
                    window.addEventListener('mousedown', onMouseDown, true);
                    window.addEventListener('click', onClick, true);

                    this.cleanupPathSelectListeners = () => {
                        for (const evt of modifierEvents) {
                            window.removeEventListener(
                                evt,
                                syncModifierState,
                                true,
                            );
                        }
                        window.removeEventListener('blur', resetModifierState);
                        window.removeEventListener(
                            'mousedown',
                            onMouseDown,
                            true,
                        );
                        window.removeEventListener('click', onClick, true);
                    };
                }

                public override dispose(): void {
                    resetModifierState();
                    this.cleanupPathSelectListeners?.();
                    super.dispose();
                }

                public update(): void {
                    super.update();

                    const _this = this as any as PrivatePlayerControls;
                    if (!(modifierState.ctrl && modifierState.alt)) {
                        if (this.isPathSelectActive) {
                            this.isPathSelectActive = false;
                            _this.resetPathData?.();
                        }
                        return;
                    }

                    this.isPathSelectActive = true;

                    const result = getPathNodesUnderCursor(_this);
                    if (!result) {
                        _this.game.highlightPathData = null;
                        return;
                    }

                    _this.game.highlightPathData = {
                        node: result.node,
                        path: result.pathNodes,
                        branches: [],
                        input: [],
                        output: [],
                        sameNodes: [],
                        lastGraphUpdate: _this.game.gameMap.graph.lastUpdate,
                    };
                }
            };
        },
    );
};
