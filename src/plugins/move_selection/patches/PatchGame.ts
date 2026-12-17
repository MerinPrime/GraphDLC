import type { GameMap } from '@logic-arrows/game-logic/game-map';
import type { GameRender } from '@logic-arrows/game-render/game-render';
import type { Game } from '@logic-arrows/player/game';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { PatchLoader } from 'src/core/PatchLoader';
import { ArrowSignal } from 'src/core/utils/ArrowSignal';
import type { IPatcher } from '../../Patcher';
import type { RenderMoveContext } from './types';

interface PrivateGame {
    gameMap: GameMap;
    readonly render: GameRender;

    updateTime: number;
    tps: number;
    tick: number;
    updatesPerSecond: number;
}

export const PatchGame: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch('Game', (_module: typeof Game) => {
        return class Game extends _module {
            public renderMoveContext: RenderMoveContext | null = null;
            public isSelectionMoving: boolean = false;

            public draw() {
                if (this.renderMoveContext) {
                    this.screenUpdated = true;
                }

                const { render } = this as any as PrivateGame;
                const { offsetX, offsetY } = this.getDrawOffsets();

                this.clearAllArrows(render, offsetX, offsetY);
                super.draw();
                this.clearSelectionArrows(render, offsetX, offsetY);
            }

            public clearAllArrows(
                render: GameRender,
                offsetX: number,
                offsetY: number,
            ) {
                if (!this.renderMoveContext) return;
                const scale = this.scale;
                const maxScreenX = this.width;
                const maxScreenY = this.height;

                const initArrows = this.renderMoveContext.initArrows;
                for (let i = 0; i < initArrows.length; i++) {
                    const arrow = initArrows[i];
                    const x = arrow.x * scale + offsetX;
                    if (x < -scale || x > maxScreenX) continue;
                    const y = arrow.y * scale + offsetY;
                    if (y < -scale || y > maxScreenY) continue;
                    render.clearArrow(x, y, scale);
                }
                const selection = this.renderMoveContext.selection;
                for (let i = 0; i < selection.length; i++) {
                    const arrow = selection[i];
                    const x = arrow.x * scale + offsetX;
                    if (x < -scale || x > maxScreenX) continue;
                    const y = arrow.y * scale + offsetY;
                    if (y < -scale || y > maxScreenY) continue;
                    render.clearArrow(x, y, scale);
                }
            }

            public clearSelectionArrows(
                render: GameRender,
                offsetX: number,
                offsetY: number,
            ) {
                if (!this.renderMoveContext) return;
                const scale = this.scale;
                const maxScreenX = this.width;
                const maxScreenY = this.height;
                const selection = this.renderMoveContext.selection;

                render.startTransparentArrowsRendering();
                render.setArrowSize(scale);
                render.setArrowAlpha(1);
                for (let i = 0; i < selection.length; i++) {
                    const arrow = selection[i];
                    const x = arrow.x * scale + offsetX;
                    if (x < -scale || x > maxScreenX) continue;
                    const y = arrow.y * scale + offsetY;
                    if (y < -scale || y > maxScreenY) continue;
                    render.drawArrow(
                        x,
                        y,
                        arrow.data.type,
                        ArrowSignal.NONE,
                        arrow.data.rotation,
                        arrow.data.flipped,
                    );
                }
                render.setSolidColor(0.25, 0.5, 1.0, 0.25);
                const s = scale * 0.05;
                const halfS = s * 0.5;
                const rectSize = scale + s;
                for (let i = 0; i < selection.length; i++) {
                    const arrow = selection[i];
                    const x = arrow.x * scale + offsetX - halfS;
                    if (x < -rectSize || x > maxScreenX) continue;
                    const y = arrow.y * scale + offsetY - halfS;
                    if (y < -rectSize || y > maxScreenY) continue;
                    render.drawSolidColorRect(x, y, rectSize, rectSize);
                }
            }
        };
    });
};
