import type { Chunk } from '@logic-arrows/game-logic/chunk';
import { CHUNK_SIZE } from '@logic-arrows/game-logic/game-constants';
import type { GameMap } from '@logic-arrows/game-logic/game-map';
import type { MapInfo } from '@logic-arrows/game-logic/map-info';
import type { Navigation } from '@logic-arrows/pages/navigation';
import type { NavigationActionType } from '@logic-arrows/pages/navigation-action-type';
import type { Backend } from '@logic-arrows/utils/backend';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { IPatcher } from '../../Patcher';

function decodeBase64ToBytes(text: string): Uint8Array {
    let clean = text.trim();
    if (clean.startsWith('{')) {
        try {
            const json = JSON.parse(clean);
            if (typeof json.data === 'string') clean = json.data;
        } catch {}
    }
    const binary = atob(clean.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export interface ClipZone {
    mode: 'keep' | 'cut';
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

interface SplitClips {
    keep: ClipZone[];
    cut: ClipZone[];
}

export function parseClipParam(clipStr?: string | null): ClipZone[] {
    if (!clipStr) return [];
    const zones: ClipZone[] = [];
    for (const raw of clipStr.split('~')) {
        const part = raw.trim();
        if (!part) continue;
        const prefix = part[0]?.toLowerCase();
        if (prefix !== 'k' && prefix !== 'c') continue;
        const coords = part.slice(1).split(',');
        if (coords.length !== 4) continue;
        const x1 = Number.parseInt(coords[0], 10);
        const y1 = Number.parseInt(coords[1], 10);
        const x2 = Number.parseInt(coords[2], 10);
        const y2 = Number.parseInt(coords[3], 10);
        if ([x1, y1, x2, y2].some(Number.isNaN)) continue;
        zones.push({
            mode: prefix === 'k' ? 'keep' : 'cut',
            x1: Math.min(x1, x2),
            y1: Math.min(y1, y2),
            x2: Math.max(x1, x2),
            y2: Math.max(y1, y2),
        });
    }
    return zones;
}

function splitClips(clips: ClipZone[]): SplitClips {
    const keep: ClipZone[] = [];
    const cut: ClipZone[] = [];
    for (const z of clips) {
        if (z.mode === 'keep') keep.push(z);
        else cut.push(z);
    }
    return { keep, cut };
}

function isInsideClip(x: number, y: number, zone: ClipZone): boolean {
    return x >= zone.x1 && x <= zone.x2 && y >= zone.y1 && y <= zone.y2;
}

function rectIntersectsClip(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    zone: ClipZone,
): boolean {
    return !(
        maxX < zone.x1 ||
        minX > zone.x2 ||
        maxY < zone.y1 ||
        minY > zone.y2
    );
}

function rectInsideClip(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    zone: ClipZone,
): boolean {
    return (
        minX >= zone.x1 && maxX <= zone.x2 && minY >= zone.y1 && maxY <= zone.y2
    );
}

const CHUNK_CLIP_SKIP = 0;
const CHUNK_CLIP_PARTIAL = 1;
const CHUNK_CLIP_KEEP_ALL = 2;
type ChunkClipState =
    | typeof CHUNK_CLIP_SKIP
    | typeof CHUNK_CLIP_PARTIAL
    | typeof CHUNK_CLIP_KEEP_ALL;

function classifyChunkClip(
    chunkX: number,
    chunkY: number,
    { keep, cut }: SplitClips,
): ChunkClipState {
    if (keep.length === 0 && cut.length === 0) return CHUNK_CLIP_KEEP_ALL;

    const minX = chunkX * CHUNK_SIZE;
    const minY = chunkY * CHUNK_SIZE;
    const maxX = minX + CHUNK_SIZE - 1;
    const maxY = minY + CHUNK_SIZE - 1;

    let allInKeep = keep.length === 0;
    if (!allInKeep) {
        let anyKeepOverlap = false;
        for (let i = 0; i < keep.length; i++) {
            const z = keep[i];
            if (rectIntersectsClip(minX, minY, maxX, maxY, z)) {
                anyKeepOverlap = true;
                if (rectInsideClip(minX, minY, maxX, maxY, z)) {
                    allInKeep = true;
                    break;
                }
            }
        }
        if (!anyKeepOverlap) return CHUNK_CLIP_SKIP;
    }

    let anyCutOverlap = false;
    for (let i = 0; i < cut.length; i++) {
        const z = cut[i];
        if (rectIntersectsClip(minX, minY, maxX, maxY, z)) {
            if (rectInsideClip(minX, minY, maxX, maxY, z)) {
                return CHUNK_CLIP_SKIP;
            }
            anyCutOverlap = true;
        }
    }

    return allInKeep && !anyCutOverlap
        ? CHUNK_CLIP_KEEP_ALL
        : CHUNK_CLIP_PARTIAL;
}

function shouldKeepBySplitClips(
    x: number,
    y: number,
    { keep, cut }: SplitClips,
): boolean {
    if (keep.length > 0) {
        let inKeep = false;
        for (let i = 0; i < keep.length; i++) {
            if (isInsideClip(x, y, keep[i])) {
                inKeep = true;
                break;
            }
        }
        if (!inKeep) return false;
    }
    for (let i = 0; i < cut.length; i++) {
        if (isInsideClip(x, y, cut[i])) return false;
    }
    return true;
}

function skipChunkInBuffer(buffer: Uint8Array, index: number): number {
    const arrowsTypesCount = buffer[index++] + 1;
    for (let j = 0; j < arrowsTypesCount; j++) {
        index++; // type
        const typeCount = buffer[index++] + 1;
        index += typeCount * 2;
    }
    return index;
}

function readChunkHeader(
    buffer: Uint8Array,
    index: number,
): { chunkX: number; chunkY: number; nextIndex: number } {
    let chunkX = buffer[index++];
    chunkX |= (buffer[index++] & 0x7f) << 8;
    if ((buffer[index - 1] & 0x80) !== 0) chunkX = -chunkX;

    let chunkY = buffer[index++];
    chunkY |= (buffer[index++] & 0x7f) << 8;
    if ((buffer[index - 1] & 0x80) !== 0) chunkY = -chunkY;

    return { chunkX, chunkY, nextIndex: index };
}

export function mergeLoadWithOffset(
    map: GameMap,
    buffer: Uint8Array,
    offsetX = 0,
    offsetY = 0,
    clips: ClipZone[] = [],
): void {
    if (buffer.length < 4) {
        throw new Error('Payload too small');
    }

    let index = 0;
    let version = buffer[index++];
    version |= buffer[index++] << 8;

    if (version !== 0) {
        throw new Error(`Unsupported save version: ${version}`);
    }

    let chunksCount = buffer[index++];
    chunksCount |= buffer[index++] << 8;

    const split = splitClips(clips);
    const hasClips = clips.length > 0;
    const aligned = (offsetX & 0xf) === 0 && (offsetY & 0xf) === 0;
    const chunkOffsetX = offsetX >> 4;
    const chunkOffsetY = offsetY >> 4;

    let cachedChunkX = Number.NaN;
    let cachedChunkY = Number.NaN;
    let cachedChunk: Chunk | undefined;

    for (let i = 0; i < chunksCount; i++) {
        const header = readChunkHeader(buffer, index);
        const { chunkX, chunkY } = header;
        index = header.nextIndex;

        const clipState = hasClips
            ? classifyChunkClip(chunkX, chunkY, split)
            : CHUNK_CLIP_KEEP_ALL;

        if (clipState === CHUNK_CLIP_SKIP) {
            index = skipChunkInBuffer(buffer, index);
            continue;
        }

        const arrowsTypesCount = buffer[index++] + 1;
        const baseRawX = chunkX * CHUNK_SIZE;
        const baseRawY = chunkY * CHUNK_SIZE;

        if (aligned) {
            const targetChunkX = chunkX + chunkOffsetX;
            const targetChunkY = chunkY + chunkOffsetY;
            let targetChunk: Chunk | undefined =
                clipState === CHUNK_CLIP_KEEP_ALL
                    ? map.getOrCreateChunk(targetChunkX, targetChunkY)
                    : undefined;

            for (let j = 0; j < arrowsTypesCount; j++) {
                const type = buffer[index++];
                const typeCount = buffer[index++] + 1;

                for (let k = 0; k < typeCount; k++) {
                    const position = buffer[index++];
                    const rotation = buffer[index++];

                    const localX = position & 0xf;
                    const localY = position >> 4;

                    if (
                        clipState === CHUNK_CLIP_PARTIAL &&
                        !shouldKeepBySplitClips(
                            baseRawX + localX,
                            baseRawY + localY,
                            split,
                        )
                    ) {
                        continue;
                    }

                    if (!targetChunk) {
                        targetChunk = map.getOrCreateChunk(
                            targetChunkX,
                            targetChunkY,
                        );
                    }

                    const arrow = targetChunk.getArrow(localX, localY);
                    arrow.type = type;
                    arrow.rotation = rotation & 0x3;
                    arrow.flipped = (rotation & 0x4) !== 0;
                }
            }
            continue;
        }

        for (let j = 0; j < arrowsTypesCount; j++) {
            const type = buffer[index++];
            const typeCount = buffer[index++] + 1;

            for (let k = 0; k < typeCount; k++) {
                const position = buffer[index++];
                const rotation = buffer[index++];

                const localX = position & 0xf;
                const localY = position >> 4;

                const rawX = baseRawX + localX;
                const rawY = baseRawY + localY;

                if (
                    clipState === CHUNK_CLIP_PARTIAL &&
                    !shouldKeepBySplitClips(rawX, rawY, split)
                ) {
                    continue;
                }

                const globalX = rawX + offsetX;
                const globalY = rawY + offsetY;

                const targetChunkX = globalX >> 4;
                const targetChunkY = globalY >> 4;

                if (
                    targetChunkX !== cachedChunkX ||
                    targetChunkY !== cachedChunkY ||
                    !cachedChunk
                ) {
                    cachedChunkX = targetChunkX;
                    cachedChunkY = targetChunkY;
                    cachedChunk = map.getOrCreateChunk(
                        targetChunkX,
                        targetChunkY,
                    );
                }

                const arrow = cachedChunk.getArrow(
                    globalX & 0xf,
                    globalY & 0xf,
                );
                arrow.type = type;
                arrow.rotation = rotation & 0x3;
                arrow.flipped = (rotation & 0x4) !== 0;
            }
        }
    }
}

const CHUNK_CELL_COUNT = CHUNK_SIZE * CHUNK_SIZE;

function getOrCreateCompactChunk(
    chunks: Map<number, Uint16Array>,
    chunkX: number,
    chunkY: number,
): Uint16Array {
    const key = (chunkX << 16) | (chunkY & 0xffff);
    let cells = chunks.get(key);
    if (!cells) {
        cells = new Uint16Array(CHUNK_CELL_COUNT);
        chunks.set(key, cells);
    }
    return cells;
}

export function mergeBufferIntoCompactChunks(
    chunks: Map<number, Uint16Array>,
    buffer: Uint8Array,
    offsetX = 0,
    offsetY = 0,
    clips: ClipZone[] = [],
): void {
    if (buffer.length < 4) {
        throw new Error('Payload too small');
    }

    let index = 0;
    let version = buffer[index++];
    version |= buffer[index++] << 8;

    if (version !== 0) {
        throw new Error(`Unsupported save version: ${version}`);
    }

    let chunksCount = buffer[index++];
    chunksCount |= buffer[index++] << 8;

    const split = splitClips(clips);
    const hasClips = clips.length > 0;
    const aligned = (offsetX & 0xf) === 0 && (offsetY & 0xf) === 0;
    const chunkOffsetX = offsetX >> 4;
    const chunkOffsetY = offsetY >> 4;

    let cachedKey = 0;
    let cachedCells: Uint16Array | undefined;

    for (let i = 0; i < chunksCount; i++) {
        const header = readChunkHeader(buffer, index);
        const { chunkX, chunkY } = header;
        index = header.nextIndex;

        const clipState = hasClips
            ? classifyChunkClip(chunkX, chunkY, split)
            : CHUNK_CLIP_KEEP_ALL;

        if (clipState === CHUNK_CLIP_SKIP) {
            index = skipChunkInBuffer(buffer, index);
            continue;
        }

        const arrowsTypesCount = buffer[index++] + 1;
        const baseRawX = chunkX * CHUNK_SIZE;
        const baseRawY = chunkY * CHUNK_SIZE;

        if (aligned) {
            const targetChunkX = chunkX + chunkOffsetX;
            const targetChunkY = chunkY + chunkOffsetY;
            let targetCells: Uint16Array | undefined =
                clipState === CHUNK_CLIP_KEEP_ALL
                    ? getOrCreateCompactChunk(
                          chunks,
                          targetChunkX,
                          targetChunkY,
                      )
                    : undefined;

            for (let j = 0; j < arrowsTypesCount; j++) {
                const type = buffer[index++];
                const typeCount = buffer[index++] + 1;
                const packedType = type === 0 ? 0 : type << 8;

                for (let k = 0; k < typeCount; k++) {
                    const position = buffer[index++];
                    const rotation = buffer[index++];

                    if (
                        clipState === CHUNK_CLIP_PARTIAL &&
                        !shouldKeepBySplitClips(
                            baseRawX + (position & 0xf),
                            baseRawY + (position >> 4),
                            split,
                        )
                    ) {
                        continue;
                    }

                    if (!targetCells) {
                        targetCells = getOrCreateCompactChunk(
                            chunks,
                            targetChunkX,
                            targetChunkY,
                        );
                    }

                    targetCells[position] =
                        packedType === 0 ? 0 : packedType | (rotation & 0x7);
                }
            }
            continue;
        }

        for (let j = 0; j < arrowsTypesCount; j++) {
            const type = buffer[index++];
            const typeCount = buffer[index++] + 1;
            const packedType = type === 0 ? 0 : type << 8;

            for (let k = 0; k < typeCount; k++) {
                const position = buffer[index++];
                const rotation = buffer[index++];

                const rawX = baseRawX + (position & 0xf);
                const rawY = baseRawY + (position >> 4);

                if (
                    clipState === CHUNK_CLIP_PARTIAL &&
                    !shouldKeepBySplitClips(rawX, rawY, split)
                ) {
                    continue;
                }

                const globalX = rawX + offsetX;
                const globalY = rawY + offsetY;

                const targetChunkX = globalX >> 4;
                const targetChunkY = globalY >> 4;
                const key = (targetChunkX << 16) | (targetChunkY & 0xffff);

                if (!cachedCells || key !== cachedKey) {
                    cachedKey = key;
                    let cells = chunks.get(key);
                    if (!cells) {
                        cells = new Uint16Array(CHUNK_CELL_COUNT);
                        chunks.set(key, cells);
                    }
                    cachedCells = cells;
                }

                const targetPos = (globalX & 0xf) | ((globalY & 0xf) << 4);
                cachedCells[targetPos] =
                    packedType === 0 ? 0 : packedType | (rotation & 0x7);
            }
        }
    }
}

export function serializeCompactChunks(
    chunks: Map<number, Uint16Array>,
    estimatedBytes = 4096,
): Uint8Array {
    let out = new Uint8Array(Math.max(256, estimatedBytes));
    let outPos = 4; // reserve 2 bytes version (0,0) + 2 bytes chunksCount

    const head = new Int16Array(256);
    head.fill(-1);
    const next = new Int16Array(CHUNK_CELL_COUNT);
    const presentTypes = new Uint8Array(256);

    let writtenChunksCount = 0;

    for (const [key, cells] of chunks) {
        let presentTypesCount = 0;

        for (let pos = CHUNK_CELL_COUNT - 1; pos >= 0; pos--) {
            const val = cells[pos];
            if (val === 0) continue;
            const type = val >>> 8;
            if (head[type] === -1) {
                presentTypes[presentTypesCount++] = type;
            }
            next[pos] = head[type];
            head[type] = pos;
        }

        if (presentTypesCount === 0) continue;

        writtenChunksCount++;

        // Worst-case chunk size: 5 header bytes + 256*2 type headers + 256*2 arrows = 1029 bytes
        if (outPos + 1029 > out.length) {
            const grown = new Uint8Array(
                Math.max(out.length * 2, outPos + 1029),
            );
            grown.set(out.subarray(0, outPos));
            out = grown;
        }

        const chunkX = key >> 16;
        const chunkY = (key << 16) >> 16;

        const absX = chunkX < 0 ? -chunkX : chunkX;
        out[outPos++] = absX & 0xff;
        out[outPos++] = ((absX >> 8) & 0x7f) | (chunkX < 0 ? 0x80 : 0);

        const absY = chunkY < 0 ? -chunkY : chunkY;
        out[outPos++] = absY & 0xff;
        out[outPos++] = ((absY >> 8) & 0x7f) | (chunkY < 0 ? 0x80 : 0);

        out[outPos++] = presentTypesCount - 1;

        for (let t = 0; t < presentTypesCount; t++) {
            const type = presentTypes[t];
            out[outPos++] = type;
            const countIdx = outPos++;
            let count = 0;
            let pos = head[type];
            head[type] = -1;

            while (pos !== -1) {
                out[outPos++] = pos;
                out[outPos++] = cells[pos] & 0x7;
                count++;
                pos = next[pos];
            }

            out[countIdx] = count - 1;
        }
    }

    out[2] = writtenChunksCount & 0xff;
    out[3] = (writtenChunksCount >> 8) & 0xff;

    return out.subarray(0, outPos);
}

export const PatchNavigation: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch(
        'Navigation',
        (_module: typeof Navigation) => {
            const _Backend =
                patchLoader.getDefinition<typeof Backend>('Backend');

            const fetchMapAsync = (mapId: string): Promise<MapInfo> => {
                return new Promise((resolve, reject) => {
                    _Backend.val.getMap(mapId, (mapInfo: MapInfo) => {
                        if (mapInfo) resolve(mapInfo);
                        else reject(new Error(`Failed to load map: ${mapId}`));
                    });
                });
            };

            // @ts-expect-error
            return class Navigation extends _module {
                public goToPath(action: NavigationActionType): void {
                    if (window.location.pathname.startsWith('/map-')) {
                        const mapId: string =
                            window.location.pathname.substring(5);
                        const url = new URL(window.location.href);
                        const mergeParams = url.searchParams.getAll('merge');
                        const mainClips = parseClipParam(
                            url.searchParams.get('clip'),
                        );

                        if (
                            mergeParams.length === 0 &&
                            mainClips.length === 0
                        ) {
                            _Backend.val.getMap(mapId, (mapInfo: MapInfo) =>
                                // @ts-expect-error
                                this.goToGame(action, mapInfo),
                            );
                            return;
                        }

                        (async () => {
                            try {
                                const mergeConfigs = mergeParams.map(
                                    (param) => {
                                        const [id, xStr, yStr, clipStr] =
                                            param.split(':');
                                        return {
                                            id,
                                            offsetX:
                                                parseInt(xStr || '0', 10) || 0,
                                            offsetY:
                                                parseInt(yStr || '0', 10) || 0,
                                            clips: parseClipParam(clipStr),
                                        };
                                    },
                                );

                                const fetchCache = new Map<
                                    string,
                                    Promise<MapInfo>
                                >();
                                const getMapCached = (
                                    id: string,
                                ): Promise<MapInfo> => {
                                    let promise = fetchCache.get(id);
                                    if (!promise) {
                                        promise = fetchMapAsync(id);
                                        fetchCache.set(id, promise);
                                    }
                                    return promise;
                                };

                                const mergedMapInfos = await Promise.all([
                                    getMapCached(mapId),
                                    ...mergeConfigs.map((c) =>
                                        getMapCached(c.id),
                                    ),
                                ]);
                                const mainMapInfo = mergedMapInfos[0];

                                const bytesCache = new Map<
                                    string,
                                    Uint8Array
                                >();
                                const getBytesCached = (
                                    id: string,
                                    data: string,
                                ): Uint8Array => {
                                    let bytes = bytesCache.get(id);
                                    if (!bytes) {
                                        bytes = decodeBase64ToBytes(data);
                                        bytesCache.set(id, bytes);
                                    }
                                    return bytes;
                                };

                                const compactChunks = new Map<
                                    number,
                                    Uint16Array
                                >();
                                let estimatedBytes = 0;

                                const mainBytes = getBytesCached(
                                    mapId,
                                    mainMapInfo.data,
                                );
                                estimatedBytes += mainBytes.length;
                                mergeBufferIntoCompactChunks(
                                    compactChunks,
                                    mainBytes,
                                    0,
                                    0,
                                    mainClips,
                                );

                                for (let i = 0; i < mergeConfigs.length; i++) {
                                    const cfg = mergeConfigs[i];
                                    const mapBytes = getBytesCached(
                                        cfg.id,
                                        mergedMapInfos[i + 1].data,
                                    );
                                    estimatedBytes += mapBytes.length;
                                    mergeBufferIntoCompactChunks(
                                        compactChunks,
                                        mapBytes,
                                        cfg.offsetX,
                                        cfg.offsetY,
                                        cfg.clips,
                                    );
                                }

                                const savedBytes = serializeCompactChunks(
                                    compactChunks,
                                    estimatedBytes,
                                );
                                mainMapInfo.data =
                                    encodeBytesToBase64(savedBytes);

                                // @ts-expect-error
                                this.goToGame(action, mainMapInfo);
                            } catch (err) {
                                console.error(
                                    'Failed to merge maps from URL query:',
                                    err,
                                );
                                _Backend.val.getMap(mapId, (mapInfo: MapInfo) =>
                                    // @ts-expect-error
                                    this.goToGame(action, mapInfo),
                                );
                            }
                        })();
                    }
                    //@ts-expect-error
                    else super.goToPath(action);
                }
            };
        },
    );
};
