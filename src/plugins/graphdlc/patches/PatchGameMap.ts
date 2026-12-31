import type { Arrow } from '@logic-arrows/game-logic/arrow';
import type { Chunk } from '@logic-arrows/game-logic/chunk';
import { CHUNK_SIZE } from '@logic-arrows/game-logic/game-constants';
import type { GameMap } from '@logic-arrows/game-logic/game-map';
import type { PlayerSettings } from '@logic-arrows/player/player-settings';
import type { GraphDLC } from 'src/core/GraphDLC';
import { Graph } from 'src/core/graph/ast/Graph';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { IPatcher } from '../../Patcher';

interface PrivateGameMap {
    getOrCreateChunkByArrowCoordinates(x: number, y: number): Chunk;
}

export const PatchGameMap: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    const _PlayerSettings =
        patchLoader.getDefinition<typeof PlayerSettings>('PlayerSettings');

    patchLoader.addDefinitionPatch('GameMap', (_module: typeof GameMap) => {
        return class GameMap extends _module {
            private _graph: Graph | null = null;
            public isMain: boolean = false;

            public constructor(isMain: boolean = false) {
                super();
                this.isMain = isMain;
            }

            public get graph(): Graph {
                if (this._graph === null) {
                    if (!this.isMain) {
                        console.warn('Trying to get graph from not main map');
                    }
                    this._graph = new Graph(this);
                }
                return this._graph;
            }

            public setArrowType(
                globalX: number,
                globalY: number,
                type: number,
                player?: boolean,
            ): void {
                const chunk = (
                    this as any as PrivateGameMap
                ).getOrCreateChunkByArrowCoordinates(globalX, globalY);
                const arrow = chunk.getArrow(
                    globalX - chunk.x * CHUNK_SIZE,
                    globalY - chunk.y * CHUNK_SIZE,
                );
                const oldType = arrow.type;
                super.setArrowType(globalX, globalY, type, player);
                if (oldType === arrow.type) return;
                const newType = arrow.type;
                if (this.isMain)
                    this.graph.updateArrowType(
                        arrow,
                        chunk,
                        globalX,
                        globalY,
                        oldType,
                        newType,
                    );
            }

            public setArrowRotation(
                globalX: number,
                globalY: number,
                rotation: number,
                player?: boolean,
            ): void {
                const chunk = (
                    this as any as PrivateGameMap
                ).getOrCreateChunkByArrowCoordinates(globalX, globalY);
                const arrow = chunk.getArrow(
                    globalX - chunk.x * CHUNK_SIZE,
                    globalY - chunk.y * CHUNK_SIZE,
                );
                const oldRotation = arrow.rotation;
                super.setArrowRotation(globalX, globalY, rotation, player);
                if (oldRotation === arrow.rotation) return;
                const newRotation = arrow.rotation;
                if (this.isMain)
                    this.graph.updateArrowRotation(
                        arrow,
                        chunk,
                        globalX,
                        globalY,
                        newRotation,
                    );
            }

            public setArrowFlipped(
                globalX: number,
                globalY: number,
                flipped: boolean,
                player?: boolean,
            ): void {
                const chunk = (
                    this as any as PrivateGameMap
                ).getOrCreateChunkByArrowCoordinates(globalX, globalY);
                const arrow = chunk.getArrow(
                    globalX - chunk.x * CHUNK_SIZE,
                    globalY - chunk.y * CHUNK_SIZE,
                );
                const oldFlipped = arrow.flipped;
                super.setArrowFlipped(globalX, globalY, flipped, player);
                if (oldFlipped === arrow.flipped) return;
                const newFlipped = arrow.flipped;
                if (this.isMain)
                    this.graph.updateArrowFlipped(
                        arrow,
                        chunk,
                        globalX,
                        globalY,
                        newFlipped,
                    );
            }

            public removeArrow(
                globalX: number,
                globalY: number,
                player?: boolean,
            ): void {
                const chunk = this.getChunkByArrowCoordinates(globalX, globalY);
                if (!chunk) return;
                const arrow = chunk.getArrow(
                    globalX - chunk.x * CHUNK_SIZE,
                    globalY - chunk.y * CHUNK_SIZE,
                );
                if (!arrow) return;
                super.removeArrow(globalX, globalY, player);
                if (this.isMain)
                    this.graph.updateArrowState(arrow, chunk, globalX, globalY);
            }

            public updateArrowState(
                arrow: Arrow,
                chunk: Chunk,
                chunkX: number,
                chunkY: number,
            ) {
                if (this.isMain)
                    this.graph.updateArrowState(arrow, chunk, chunkX, chunkY);
            }

            public setArrowState(
                globalX: number,
                globalY: number,
                type: number,
                rotation: number,
                flipped: boolean,
                player: boolean = true,
            ): void {
                const chunk = (
                    this as any as PrivateGameMap
                ).getOrCreateChunkByArrowCoordinates(globalX, globalY);
                const arrow = chunk.getArrow(
                    globalX - chunk.x * CHUNK_SIZE,
                    globalY - chunk.y * CHUNK_SIZE,
                );

                if (player && !arrow.canBeEdited) return;
                if (
                    player &&
                    _PlayerSettings.val.levelArrows.includes(arrow.type)
                ) {
                    return;
                }

                const typeChanged = arrow.type !== type;
                const rotChanged = arrow.rotation !== rotation;
                const flipChanged = arrow.flipped !== flipped;
                if (!typeChanged && !rotChanged && !flipChanged) return;

                if (typeChanged) arrow.signal = 0;
                arrow.type = type;
                arrow.rotation = rotation;
                arrow.flipped = flipped;
                chunk.setUpdated();
                chunk.markRenderDirty();

                if (this.isMain) {
                    this.graph.updateArrowState(arrow, chunk, globalX, globalY);
                }
            }

            public clearChunkIfEmpty(chunk: Chunk): void {
                // TIP: Graph stores all connections include empty arrows
                if (!this.isMain) super.clearChunkIfEmpty(chunk);
            }

            public clear(): void {
                this.chunks.forEach((chunk: Chunk) => {
                    chunk.getArrows().forEach((arrow) => {
                        arrow.astIndex = null;
                    });
                });
                super.clear();
                if (this.isMain) this.graph.clear();
            }

            public getOrCreateArrow(x: number, y: number): [Chunk, Arrow] {
                const chunkX = Math.floor(x / CHUNK_SIZE);
                const chunkY = Math.floor(y / CHUNK_SIZE);
                const chunk = this.getOrCreateChunk(chunkX, chunkY);
                return [
                    chunk,
                    chunk.getArrow(
                        x - chunkX * CHUNK_SIZE,
                        y - chunkY * CHUNK_SIZE,
                    ),
                ];
            }
        };
    });
};
