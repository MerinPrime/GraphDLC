import type { Arrow } from '@logic-arrows/game-logic/arrow';
import type { ArrowData } from '@logic-arrows/game-logic/arrow-data';
import type { Game } from '@logic-arrows/player/game';
import type { GameHistory } from '@logic-arrows/player/game-history';
import type { PlayerAccess } from '@logic-arrows/player/player-access';
import type { PlayerArrowActions } from '@logic-arrows/player/player-arrow-actions';
import type { PlayerSettings } from '@logic-arrows/player/player-settings';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { IPatcher } from '../../Patcher';

interface PrivatePlayerArrowActions {
    readonly game: Game;
    readonly history: GameHistory | null;
    readonly getPlayerAccess: () => PlayerAccess;
    pathStartPos: [number, number] | null;
}

interface PasteDragState {
    copiedArrows: Map<string, Arrow>;
    size: number;
    mouseX: number;
    mouseY: number;
    rotation: number;
    flipped: boolean;
}

function parseCoords(key: string): [number, number] {
    const commaIdx = key.indexOf(',');
    return [
        parseInt(key.slice(0, commaIdx), 10),
        parseInt(key.slice(commaIdx + 1), 10),
    ];
}

export const PatchPlayerArrowActions: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    const _ArrowData = patchLoader.getDefinition<typeof ArrowData>('ArrowData');
    const _PlayerSettings =
        patchLoader.getDefinition<typeof PlayerSettings>('PlayerSettings');

    patchLoader.addDefinitionPatch(
        'PlayerArrowActions',
        (_module: typeof PlayerArrowActions) => {
            return class PlayerArrowActions extends _module {
                private lastPasteDragState: PasteDragState | null = null;

                public override resetDragState(): void {
                    this.lastPasteDragState = null;
                    super.resetDragState();
                }

                public override setArrows(
                    mouseX: number,
                    mouseY: number,
                ): void {
                    const _this = this as any as PrivatePlayerArrowActions;
                    const copiedArrows =
                        _this.game.selectedMap.getCopiedArrows();

                    if (copiedArrows.size <= 1) {
                        super.setArrows(mouseX, mouseY);
                        return;
                    }

                    if (!_this.getPlayerAccess().canSetArrows) return;
                    if (_this.pathStartPos !== null) {
                        const pathStartX = Math.floor(_this.pathStartPos[0]);
                        const pathStartY = Math.floor(_this.pathStartPos[1]);
                        if (mouseX !== pathStartX || mouseY !== pathStartY)
                            return;
                    }

                    const rotation = _this.game.selectedMap.getRotationState();
                    const flipped = Boolean(
                        (_this.game.selectedMap as any).flipState,
                    );

                    if (
                        this.lastPasteDragState !== null &&
                        this.lastPasteDragState.copiedArrows === copiedArrows &&
                        this.lastPasteDragState.size === copiedArrows.size &&
                        this.lastPasteDragState.mouseX === mouseX &&
                        this.lastPasteDragState.mouseY === mouseY &&
                        this.lastPasteDragState.rotation === rotation &&
                        this.lastPasteDragState.flipped === flipped
                    ) {
                        return;
                    }

                    this.lastPasteDragState = {
                        copiedArrows,
                        size: copiedArrows.size,
                        mouseX,
                        mouseY,
                        rotation,
                        flipped,
                    };

                    const pivot = _this.game.getCurrentPivotPoint();
                    let minX = Number.MAX_SAFE_INTEGER;
                    let minY = Number.MAX_SAFE_INTEGER;
                    let maxX = Number.MIN_SAFE_INTEGER;
                    let maxY = Number.MIN_SAFE_INTEGER;

                    const entries: Array<[number, number, Arrow]> = [];
                    copiedArrows.forEach((arrow, arrowKey) => {
                        const [x, y] = parseCoords(arrowKey);
                        if (x < minX) minX = x;
                        if (y < minY) minY = y;
                        if (x > maxX) maxX = x;
                        if (y > maxY) maxY = y;
                        if (
                            _PlayerSettings.val.levelArrows.includes(arrow.type)
                        ) {
                            return;
                        }
                        entries.push([x, y, arrow]);
                    });

                    if (entries.length === 0) return;

                    let pivotX = pivot[0];
                    let pivotY = pivot[1];
                    if (rotation % 2 === 1) {
                        [pivotX, pivotY] = [pivot[1], pivot[0]];
                    }
                    const centerOffsetX = Math.floor((minX + maxX) * pivotX);
                    const centerOffsetY = Math.floor((minY + maxY) * pivotY);

                    const gameMap = _this.game.gameMap;
                    const history = _this.history;
                    const updater = gameMap.graph.updater;

                    updater.beginBatch();
                    try {
                        for (let i = 0; i < entries.length; i++) {
                            const [x, y, arrow] = entries[i];
                            const finalX = mouseX + x - centerOffsetX;
                            const finalY = mouseY + y - centerOffsetY;

                            if (history !== null) {
                                const arrowOld = _ArrowData.val.fromArrow(
                                    gameMap.getArrow(finalX, finalY),
                                );
                                const arrowNew = _ArrowData.val.fromState(
                                    arrow.type,
                                    arrow.rotation,
                                    arrow.flipped,
                                );
                                history.addChange(
                                    finalX,
                                    finalY,
                                    arrowOld,
                                    arrowNew,
                                );
                            }

                            gameMap.setArrowState(
                                finalX,
                                finalY,
                                arrow.type,
                                arrow.rotation,
                                arrow.flipped,
                            );
                        }
                    } finally {
                        updater.endBatch();
                    }
                }
            };
        },
    );
};
