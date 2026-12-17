import type { Arrow } from '@logic-arrows/game-logic/arrow';
import type { Chunk } from '@logic-arrows/game-logic/chunk';
import {
    CELL_SIZE,
    CHUNK_AREA,
    CHUNK_SIZE,
} from '@logic-arrows/game-logic/game-constants';
import type { GameMap } from '@logic-arrows/game-logic/game-map';
import type { GameRender } from '@logic-arrows/game-render/game-render';
import type { Game } from '@logic-arrows/player/game';
import { PLATFORM } from '@logic-arrows/utils/platform';
import type { GraphDLC } from 'src/core/GraphDLC';
import { NodeSignal } from 'src/core/graph/engines/core/NodeSignal';
import { ActiveNodeDebugFlags } from 'src/core/graph/engines/core/types/ActiveNodesDebug';
import type { PatchLoader } from 'src/core/PatchLoader';
import { ACTIVE_SIGNALS, ArrowSignal } from 'src/core/utils/ArrowSignal';
import { ArrowType } from 'src/core/utils/ArrowType';
import { Bounds } from 'src/core/utils/Bounds';
import type { IPatcher } from '../../Patcher';
import {
    DebugMode,
    DebugModeSetting,
} from '../settings/tools/DebugModeSetting';

interface PrivateGame {
    gameMap: GameMap;
    readonly render: GameRender;
    drawSelectedArrows(): void;
}

interface CopiedArrowsCache {
    map: Map<string, Arrow>;
    size: number;
    rotation: number;
    flipped: boolean;
    firstArrow: Arrow | undefined;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    entries: Array<[number, number, Arrow]>;
}

let bulkIndicesBuffer = new Uint32Array(1024);
let bulkChunksBuffer = new Uint32Array(256);

export const PatchGame: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch('Game', (_module: typeof Game) => {
        // @ts-expect-error overrides private base method drawSelectedArrows
        return class Game extends _module {
            private copiedArrowsCache: CopiedArrowsCache | null = null;

            public constructor(canvas: HTMLCanvasElement) {
                super(canvas);
                const _this = this as any as PrivateGame;
                _this.gameMap.isMain = location.pathname.startsWith('/map');
            }

            public getArrowAtCursor(): Arrow | undefined {
                return this.gameMap.getArrow(
                    this.mousePosition[0],
                    this.mousePosition[1],
                );
            }

            public getDrawOffsets(): { offsetX: number; offsetY: number } {
                const alignCorrection = 0.025 * this.scale;
                return {
                    offsetX:
                        (this.offset[0] * this.scale) / CELL_SIZE +
                        alignCorrection,
                    offsetY:
                        (this.offset[1] * this.scale) / CELL_SIZE +
                        alignCorrection,
                };
            }

            private getViewportBounds(): Bounds {
                const minX =
                    Math.floor(-this.offset[0] / CELL_SIZE / CHUNK_SIZE) - 1;
                const minY =
                    Math.floor(-this.offset[1] / CELL_SIZE / CHUNK_SIZE) - 1;
                const maxX =
                    Math.floor(
                        -this.offset[0] / CELL_SIZE / CHUNK_SIZE +
                            this.width / this.scale / CHUNK_SIZE,
                    ) + CHUNK_SIZE;
                const maxY =
                    Math.floor(
                        -this.offset[1] / CELL_SIZE / CHUNK_SIZE +
                            this.height / this.scale / CHUNK_SIZE,
                    ) + CHUNK_SIZE;

                return new Bounds(
                    minX * CHUNK_SIZE,
                    minY * CHUNK_SIZE,
                    maxX * CHUNK_SIZE,
                    maxY * CHUNK_SIZE,
                );
            }

            public focusOnCell(x: number, y: number, speed: number = 1): void {
                const boxWidth: number =
                    this.width / 40 / window.devicePixelRatio;
                const boxHeight: number =
                    this.height / 40 / window.devicePixelRatio;

                const x0 = x - boxWidth / 2;
                const x1 = x + boxWidth / 2;
                const y0 = y - boxHeight / 2;
                const y1 = y + boxHeight / 2;

                this.focusOnBox(x0, y0, x1, y1, 0, speed);
            }

            public draw() {
                const graph = this.gameMap.graph;
                const engine = graph.engine;

                const bounds = this.getViewportBounds();

                const dirtyChunksIdx = engine.getDirtyChunks(true, bounds);
                const visibleChunks: Array<{ chunk: Chunk; idx: number }> = [];

                for (let i = 0; i < dirtyChunksIdx.length; i++) {
                    const dirtyChunkIdx = dirtyChunksIdx[i];
                    const chunk = graph.getChunkByIdx(dirtyChunkIdx);
                    if (chunk) {
                        visibleChunks.push({ chunk, idx: dirtyChunkIdx });
                    }
                }

                graph.markCyclesChunksDirty();

                if (visibleChunks.length > 0) {
                    if (
                        engine.capabilities.bulkRender &&
                        engine.fillChunksSignalsBulk
                    ) {
                        const count = visibleChunks.length;
                        if (bulkChunksBuffer.length < count) {
                            bulkChunksBuffer = new Uint32Array(
                                Math.max(count, bulkChunksBuffer.length * 2),
                            );
                        }
                        for (let i = 0; i < count; i++) {
                            bulkChunksBuffer[i] = visibleChunks[i].idx;
                        }

                        const signals = engine.fillChunksSignalsBulk(
                            bulkChunksBuffer.subarray(0, count),
                        );

                        let offset = 0;
                        for (let i = 0; i < count; i++) {
                            const chunk = visibleChunks[i].chunk;
                            const arrows = chunk.getArrows();
                            for (let j = 0; j < CHUNK_AREA; j++) {
                                const arrow = arrows[j];
                                const signal = signals[offset++];
                                if (signal === NodeSignal.ACTIVE) {
                                    arrow.signal = ACTIVE_SIGNALS[arrow.type];
                                } else if (signal === NodeSignal.PENDING) {
                                    arrow.signal = ArrowSignal.BLUE;
                                } else {
                                    arrow.signal = ArrowSignal.NONE;
                                }
                            }
                            chunk.markRenderDirty();
                        }
                    } else if (
                        engine.capabilities.bulkRender &&
                        engine.fillNodeSignalsBulk
                    ) {
                        const totalArrows = visibleChunks.length * CHUNK_AREA;
                        if (bulkIndicesBuffer.length < totalArrows) {
                            bulkIndicesBuffer = new Uint32Array(
                                Math.max(
                                    totalArrows,
                                    bulkIndicesBuffer.length * 2,
                                ),
                            );
                        }

                        let offset = 0;
                        for (let i = 0; i < visibleChunks.length; i++) {
                            const chunk = visibleChunks[i].chunk;
                            const arrows = chunk.getArrows();
                            for (let j = 0; j < CHUNK_AREA; j++) {
                                const arrow = arrows[j];
                                const astIndex = arrow.astIndex;
                                bulkIndicesBuffer[offset++] =
                                    astIndex != null &&
                                    arrow.type !== ArrowType.EMPTY
                                        ? astIndex
                                        : 0xffffffff;
                            }
                        }

                        const signals = engine.fillNodeSignalsBulk(
                            bulkIndicesBuffer.subarray(0, totalArrows),
                        );

                        offset = 0;
                        for (let i = 0; i < visibleChunks.length; i++) {
                            const chunk = visibleChunks[i].chunk;
                            const arrows = chunk.getArrows();
                            for (let j = 0; j < CHUNK_AREA; j++) {
                                const arrow = arrows[j];
                                if (
                                    arrow.astIndex == null ||
                                    arrow.type === ArrowType.EMPTY
                                ) {
                                    arrow.signal = ArrowSignal.NONE;
                                } else {
                                    const signal = signals[offset];
                                    if (signal === NodeSignal.ACTIVE) {
                                        arrow.signal =
                                            ACTIVE_SIGNALS[arrow.type];
                                    } else if (signal === NodeSignal.PENDING) {
                                        arrow.signal = ArrowSignal.BLUE;
                                    } else {
                                        arrow.signal = ArrowSignal.NONE;
                                    }
                                }
                                offset++;
                            }
                            chunk.markRenderDirty();
                        }
                    } else {
                        visibleChunks.forEach(({ chunk }) => {
                            chunk.getArrows().forEach((arrow) => {
                                if (
                                    arrow.astIndex == null ||
                                    arrow.type === ArrowType.EMPTY
                                ) {
                                    arrow.signal = ArrowSignal.NONE;
                                    return;
                                }
                                const signal = engine.getNodeSignal(
                                    arrow.astIndex,
                                );
                                if (signal === NodeSignal.ACTIVE)
                                    arrow.signal = ACTIVE_SIGNALS[arrow.type];
                                else if (signal === NodeSignal.PENDING)
                                    arrow.signal = ArrowSignal.BLUE;
                                else arrow.signal = ArrowSignal.NONE;
                            });
                            chunk.markRenderDirty();
                        });
                    }
                }

                super.draw();

                const { render } = this as any as PrivateGame;
                render.setShowBorder(false);

                const { offsetX, offsetY } = this.getDrawOffsets();

                graph.debugger.render(bounds, (x, y, [r, g, b, a]) => {
                    render.setSolidColor(r, g, b, a);
                    render.drawSolidColorRect(
                        x * this.scale + offsetX,
                        y * this.scale + offsetY,
                        this.scale,
                        this.scale,
                    );
                });

                if (
                    DebugModeSetting.value === DebugMode.SHOW_CHANGES &&
                    engine.capabilities.supportDebugNodes
                ) {
                    render.setShowBorder(true);
                    const nodeIndices = engine.getActiveNodeIndices();
                    const nodeFlags = engine.getActiveNodeFlags();
                    const count = nodeIndices.length;
                    let lastIsSkipped: boolean | null = null;

                    for (let i = 0; i < count; i++) {
                        const node = graph.getNode(nodeIndices[i]);
                        if (!node) continue;

                        const gx = node.globalX;
                        const gy = node.globalY;
                        if (!bounds.InBounds(gx, gy)) {
                            continue;
                        }

                        const flags = nodeFlags[i];
                        const isSkipped =
                            (flags & ActiveNodeDebugFlags.SKIPPED) !== 0;

                        if (isSkipped !== lastIsSkipped) {
                            if (isSkipped) {
                                render.setSolidColor(0.9, 0.55, 0.1, 0.35);
                            } else {
                                render.setSolidColor(0.15, 0.9, 0.25, 0.45);
                            }
                            lastIsSkipped = isSkipped;
                        }

                        render.drawSolidColorRect(
                            gx * this.scale + offsetX,
                            gy * this.scale + offsetY,
                            this.scale,
                            this.scale,
                        );
                    }
                }

                render.setShowBorder(true);
            }

            private drawSelectedArrows(): void {
                const { render } = this as any as PrivateGame;
                if (render === null) return;
                if (
                    !this.drawPastedArrows ||
                    !(PLATFORM !== 'mobile' || this.isInPasteMode)
                ) {
                    return;
                }

                const selectedArrows = this.selectedMap.getCopiedArrows();
                if (selectedArrows.size <= 1) {
                    // @ts-expect-error call base private method
                    super.drawSelectedArrows();
                    return;
                }

                this.screenUpdated = true;

                const clampedScale = Math.max(4, Math.min(20, this.scale));
                const alpha = 0.5 + (0.5 * (20 - clampedScale)) / (20 - 4);
                render.setArrowAlpha(alpha);

                const rotation = this.selectedMap.getRotationState();
                const flipped = Boolean((this.selectedMap as any).flipState);
                const firstArrow = selectedArrows.values().next().value;

                let cache = this.copiedArrowsCache;
                if (
                    cache === null ||
                    cache.map !== selectedArrows ||
                    cache.size !== selectedArrows.size ||
                    cache.rotation !== rotation ||
                    cache.flipped !== flipped ||
                    cache.firstArrow !== firstArrow
                ) {
                    let minX = Number.MAX_SAFE_INTEGER;
                    let minY = Number.MAX_SAFE_INTEGER;
                    let maxX = Number.MIN_SAFE_INTEGER;
                    let maxY = Number.MIN_SAFE_INTEGER;
                    const entries: Array<[number, number, Arrow]> = [];

                    selectedArrows.forEach((arrow, key) => {
                        const commaIdx = key.indexOf(',');
                        const arrowX = parseInt(key.slice(0, commaIdx), 10);
                        const arrowY = parseInt(key.slice(commaIdx + 1), 10);
                        if (arrowX < minX) minX = arrowX;
                        if (arrowY < minY) minY = arrowY;
                        if (arrowX > maxX) maxX = arrowX;
                        if (arrowY > maxY) maxY = arrowY;
                        entries.push([arrowX, arrowY, arrow]);
                    });

                    cache = {
                        map: selectedArrows,
                        size: selectedArrows.size,
                        rotation,
                        flipped,
                        firstArrow,
                        minX,
                        minY,
                        maxX,
                        maxY,
                        entries,
                    };
                    this.copiedArrowsCache = cache;
                }

                const pivot = this.getCurrentPivotPoint();
                let pivotX = pivot[0];
                let pivotY = pivot[1];
                if (rotation % 2 === 1) {
                    [pivotX, pivotY] = [pivot[1], pivot[0]];
                }

                const offsetX = Math.floor((cache.minX + cache.maxX) * pivotX);
                const offsetY = Math.floor((cache.minY + cache.maxY) * pivotY);

                let baseX: number;
                let baseY: number;
                if (this.isInPasteMode) {
                    const centerScreenX =
                        this.width / 2 / window.devicePixelRatio;
                    const centerScreenY =
                        this.height / 2 / window.devicePixelRatio;
                    baseX =
                        (centerScreenX * window.devicePixelRatio) / this.scale -
                        this.offset[0] / CELL_SIZE;
                    baseY =
                        (centerScreenY * window.devicePixelRatio) / this.scale -
                        this.offset[1] / CELL_SIZE;
                    baseX = Math.round(baseX - (baseX < 0 ? 1 : 0));
                    baseY = Math.round(baseY - (baseY < 0 ? 1 : 0));
                } else {
                    baseX = this.mousePosition[0];
                    baseY = this.mousePosition[1];
                }

                const scale = this.scale;
                const alignX =
                    (this.offset[0] * scale) / CELL_SIZE + scale * 0.025;
                const alignY =
                    (this.offset[1] * scale) / CELL_SIZE + scale * 0.025;
                const shiftX = baseX - offsetX;
                const shiftY = baseY - offsetY;
                const maxScreenX = this.width;
                const maxScreenY = this.height;
                const entries = cache.entries;

                for (let i = 0; i < entries.length; i++) {
                    const [arrowX, arrowY, arrow] = entries[i];
                    const x = (arrowX + shiftX) * scale + alignX;
                    if (x < -scale || x > maxScreenX) continue;
                    const y = (arrowY + shiftY) * scale + alignY;
                    if (y < -scale || y > maxScreenY) continue;
                    render.drawArrow(
                        x,
                        y,
                        arrow.type,
                        arrow.signal,
                        arrow.rotation % 4,
                        arrow.flipped,
                    );
                }
            }
        };
    });
};
