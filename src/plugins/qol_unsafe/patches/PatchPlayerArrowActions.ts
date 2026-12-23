import type { Arrow } from '@logic-arrows/game-logic/arrow';
import type { Game } from '@logic-arrows/player/game';
import type { PlayerArrowActions } from '@logic-arrows/player/player-arrow-actions';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { PatchLoader } from 'src/core/PatchLoader';
import { ArrowType } from 'src/core/utils/ArrowType';
import type { IPatcher } from '../../Patcher';
import { modifierState } from './modifierState';

interface PrivatePlayerArrowActions {
    readonly game: Game;
}

interface TilingBasis {
    v1: [number, number];
    v2: [number, number];
}

interface TileCache {
    copiedArrows: Map<string, Arrow>;
    size: number;
    rotation: number;
    flipped: boolean;
    basis: TilingBasis;
}

function parseCoords(key: string): [number, number] {
    const commaIdx = key.indexOf(',');
    return [
        parseInt(key.slice(0, commaIdx), 10),
        parseInt(key.slice(commaIdx + 1), 10),
    ];
}

/**
 * Finds the tightest overlap-free 2D integer lattice basis (v1, v2) for a shape
 * using a row-major 32-bit bitset (no node-count limit, O(W*H/32) memory).
 * Prefers minimum |det(v1, v2)| (equals N for exact flush tilings), then axis
 * alignment (dy=0, dx=0), then shorter vectors.
 */
function computeTilingBasis(coords: Array<[number, number]>): TilingBasis {
    const count = coords.length;
    if (count === 0) {
        return { v1: [1, 0], v2: [0, 1] };
    }

    let minX = Number.MAX_SAFE_INTEGER;
    let minY = Number.MAX_SAFE_INTEGER;
    let maxX = Number.MIN_SAFE_INTEGER;
    let maxY = Number.MIN_SAFE_INTEGER;

    for (let i = 0; i < count; i++) {
        const x = coords[i][0];
        const y = coords[i][1];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
    }

    const width = maxX - minX + 1;
    const height = maxY - minY + 1;

    // Fast path for solid rectangles
    if (count === width * height) {
        return { v1: [width, 0], v2: [0, height] };
    }

    // Build row-major 32-bit bitset: O(width * height / 32) memory, O(count) time
    const rowWords = (width + 31) >>> 5;
    const bits = new Uint32Array(height * rowWords);
    for (let i = 0; i < count; i++) {
        const x = coords[i][0] - minX;
        const y = coords[i][1] - minY;
        bits[y * rowWords + (x >>> 5)] |= 1 << (x & 31);
    }

    // Pure bitwise overlap check between S and S + (dx, dy)
    const hasOverlap = (rawDx: number, rawDy: number): boolean => {
        let dx = rawDx;
        let dy = rawDy;
        if (dx < 0) {
            dx = -dx;
            dy = -dy;
        }
        if (dx >= width || dy >= height || dy <= -height) return false;

        const yStart = Math.max(dy, 0);
        const yEnd = dy >= 0 ? height : height + dy;
        const wordShift = dx >>> 5;
        const bitShift = dx & 31;

        if (bitShift === 0) {
            for (let y = yStart; y < yEnd; y++) {
                const rowA = y * rowWords;
                const rowB = (y - dy) * rowWords;
                for (let w = wordShift; w < rowWords; w++) {
                    if ((bits[rowA + w] & bits[rowB + w - wordShift]) !== 0) {
                        return true;
                    }
                }
            }
            return false;
        }

        const invShift = 32 - bitShift;
        for (let y = yStart; y < yEnd; y++) {
            const rowA = y * rowWords;
            const rowB = (y - dy) * rowWords;
            for (let w = wordShift; w < rowWords; w++) {
                const bw = w - wordShift;
                let shifted = bits[rowB + bw] << bitShift;
                if (bw > 0) shifted |= bits[rowB + bw - 1] >>> invShift;
                if ((bits[rowA + w] & shifted) !== 0) return true;
            }
        }
        return false;
    };

    const isValidLattice = (
        v1x: number,
        v1y: number,
        v2x: number,
        v2y: number,
    ): boolean => {
        const det = Math.abs(v1x * v2y - v1y * v2x);
        if (det < count) return false;

        const maxI = Math.ceil(
            (width * Math.abs(v2y) + height * Math.abs(v2x)) / det,
        );
        const maxJ = Math.ceil(
            (width * Math.abs(v1y) + height * Math.abs(v1x)) / det,
        );

        for (let i = -maxI; i <= maxI; i++) {
            for (let j = -maxJ; j <= maxJ; j++) {
                if (i === 0 && j === 0) continue;
                if (hasOverlap(i * v1x + j * v2x, i * v1y + j * v2y)) {
                    return false;
                }
            }
        }
        return true;
    };

    let best: TilingBasis = { v1: [width, 0], v2: [0, height] };
    let bestDet = width * height;
    let bestAxisPenalty = 0;
    let bestLenSq = width * width + height * height;

    const isBetter = (
        det: number,
        axisPenalty: number,
        lenSq: number,
    ): boolean => {
        if (det !== bestDet) return det < bestDet;
        if (axisPenalty !== bestAxisPenalty)
            return axisPenalty < bestAxisPenalty;
        return lenSq < bestLenSq;
    };

    // 1. Axis-aligned search (dy = 0, dx = 0)
    const freeDx: number[] = [];
    for (let dx = 1; dx <= width; dx++) {
        if (!hasOverlap(dx, 0)) freeDx.push(dx);
    }
    const freeDy: number[] = [];
    for (let dy = 1; dy <= height; dy++) {
        if (!hasOverlap(0, dy)) freeDy.push(dy);
    }

    for (let xi = 0; xi < freeDx.length; xi++) {
        const dx = freeDx[xi];
        for (let yi = 0; yi < freeDy.length; yi++) {
            const dy = freeDy[yi];
            const det = dx * dy;
            if (det > bestDet) break;
            if (det < count) continue;

            const lenSq = dx * dx + dy * dy;
            if (!isBetter(det, 0, lenSq)) continue;

            if (isValidLattice(dx, 0, 0, dy)) {
                best = { v1: [dx, 0], v2: [0, dy] };
                bestDet = det;
                bestAxisPenalty = 0;
                bestLenSq = lenSq;
                if (bestDet === count) return best;
            }
        }
    }

    // 2. If no exact axis-aligned tiling exists, search slanted lattice vectors
    const horiz: Array<[number, number]> = [];
    const vert: Array<[number, number]> = [];
    const maxLenSq = width * width + height * height;

    for (let dx = 1; dx <= width; dx++) {
        const dx2 = dx * dx;
        for (let dy = -height + 1; dy <= height - 1; dy++) {
            if (dx2 + dy * dy > maxLenSq) continue;
            if (!hasOverlap(dx, dy)) horiz.push([dx, dy]);
        }
    }
    for (let dy = 1; dy <= height; dy++) {
        const dy2 = dy * dy;
        for (let dx = -width + 1; dx <= width - 1; dx++) {
            if (dx * dx + dy2 > maxLenSq) continue;
            if (!hasOverlap(dx, dy)) vert.push([dx, dy]);
        }
    }

    for (let hi = 0; hi < horiz.length; hi++) {
        const v1 = horiz[hi];
        const v1x = v1[0];
        const v1y = v1[1];
        const v1LenSq = v1x * v1x + v1y * v1y;
        for (let vi = 0; vi < vert.length; vi++) {
            const v2 = vert[vi];
            const v2x = v2[0];
            const v2y = v2[1];
            const det = v1x * v2y - v1y * v2x;
            if (det < count || det > bestDet) continue;

            const axisPenalty = Math.abs(v1y) + Math.abs(v2x);
            const lenSq = v1LenSq + v2x * v2x + v2y * v2y;
            if (!isBetter(det, axisPenalty, lenSq)) continue;

            if (isValidLattice(v1x, v1y, v2x, v2y)) {
                best = { v1: [v1x, v1y], v2: [v2x, v2y] };
                bestDet = det;
                bestAxisPenalty = axisPenalty;
                bestLenSq = lenSq;
            }
        }
    }

    return best;
}

function getLatticeCoords(
    dx: number,
    dy: number,
    basis: TilingBasis,
): [number, number] {
    const { v1, v2 } = basis;
    const det = v1[0] * v2[1] - v1[1] * v2[0];
    if (det === 0) return [0, 0];

    const i = Math.round((dx * v2[1] - dy * v2[0]) / det);
    const j = Math.round((v1[0] * dy - v1[1] * dx) / det);
    return [i, j];
}

function interpolateLatticeLine(
    i0: number,
    j0: number,
    i1: number,
    j1: number,
    visit: (i: number, j: number) => void,
): void {
    const di = Math.abs(i1 - i0);
    const dj = Math.abs(j1 - j0);
    const steps = Math.max(di, dj);

    if (steps === 0) {
        visit(i1, j1);
        return;
    }

    for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        visit(Math.round(i0 + (i1 - i0) * t), Math.round(j0 + (j1 - j0) * t));
    }
}

export const PatchPlayerArrowActions: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch(
        'PlayerArrowActions',
        (_module: typeof PlayerArrowActions) => {
            return class PlayerArrowActions extends _module {
                private tileCache: TileCache | null = null;
                private tileAnchorX: number | null = null;
                private tileAnchorY: number | null = null;
                private lastLatticePos: [number, number] | null = null;
                private placedLatticeKeys = new Set<string>();

                private clearTileDragState(): void {
                    this.tileAnchorX = null;
                    this.tileAnchorY = null;
                    this.lastLatticePos = null;
                    this.placedLatticeKeys.clear();
                }

                public override resetDragState(): void {
                    this.clearTileDragState();
                    super.resetDragState();
                }

                private getTilingBasis(
                    copiedArrows: Map<string, Arrow>,
                ): TilingBasis {
                    const _this = this as any as PrivatePlayerArrowActions;
                    const rotation = _this.game.selectedMap.getRotationState();
                    const flipped = Boolean(
                        (_this.game.selectedMap as any).flipState,
                    );

                    if (
                        this.tileCache !== null &&
                        this.tileCache.copiedArrows === copiedArrows &&
                        this.tileCache.size === copiedArrows.size &&
                        this.tileCache.rotation === rotation &&
                        this.tileCache.flipped === flipped
                    ) {
                        return this.tileCache.basis;
                    }

                    const coords: Array<[number, number]> = [];
                    copiedArrows.forEach((arrow, key) => {
                        if (
                            arrow.type === ArrowType.EMPTY ||
                            arrow.type === ArrowType.LEVEL_SOURCE ||
                            arrow.type === ArrowType.LEVEL_TARGET
                        ) {
                            return;
                        }
                        coords.push(parseCoords(key));
                    });

                    const basis = computeTilingBasis(coords);
                    this.tileCache = {
                        copiedArrows,
                        size: copiedArrows.size,
                        rotation,
                        flipped,
                        basis,
                    };
                    return basis;
                }

                public override setArrows(
                    mouseX: number,
                    mouseY: number,
                ): void {
                    const _this = this as any as PrivatePlayerArrowActions;
                    const copiedArrows =
                        _this.game.selectedMap.getCopiedArrows();

                    if (
                        !modifierState.ctrl ||
                        !_this.game.drawPastedArrows ||
                        copiedArrows.size <= 1
                    ) {
                        this.clearTileDragState();
                        super.setArrows(mouseX, mouseY);
                        return;
                    }

                    const basis = this.getTilingBasis(copiedArrows);

                    if (
                        this.tileAnchorX === null ||
                        this.tileAnchorY === null
                    ) {
                        this.tileAnchorX = mouseX;
                        this.tileAnchorY = mouseY;
                        this.lastLatticePos = [0, 0];
                        this.placedLatticeKeys.clear();
                        this.placedLatticeKeys.add('0,0');
                        super.setArrows(mouseX, mouseY);
                        return;
                    }

                    const anchorX = this.tileAnchorX;
                    const anchorY = this.tileAnchorY;
                    const [targetI, targetJ] = getLatticeCoords(
                        mouseX - anchorX,
                        mouseY - anchorY,
                        basis,
                    );

                    const [prevI, prevJ] = this.lastLatticePos ?? [
                        targetI,
                        targetJ,
                    ];

                    interpolateLatticeLine(
                        prevI,
                        prevJ,
                        targetI,
                        targetJ,
                        (li, lj) => {
                            const key = `${li},${lj}`;
                            if (this.placedLatticeKeys.has(key)) return;
                            this.placedLatticeKeys.add(key);

                            const px =
                                anchorX + li * basis.v1[0] + lj * basis.v2[0];
                            const py =
                                anchorY + li * basis.v1[1] + lj * basis.v2[1];
                            super.setArrows(px, py);
                        },
                    );

                    this.lastLatticePos = [targetI, targetJ];
                }
            };
        },
    );
};
