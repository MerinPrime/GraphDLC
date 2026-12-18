import { CHUNK_SIZE } from '@logic-arrows/game-logic/game-constants';
import type { GameMap } from '@logic-arrows/game-logic/game-map';
import type { MapInfo } from '@logic-arrows/game-logic/map-info';
import type { Navigation } from '@logic-arrows/pages/navigation';
import type { NavigationActionType } from '@logic-arrows/pages/navigation-action-type';
import type { Backend } from '@logic-arrows/utils/backend';
import type { save } from '@logic-arrows/utils/save';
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

function isInsideClip(x: number, y: number, zone: ClipZone): boolean {
    return x >= zone.x1 && x <= zone.x2 && y >= zone.y1 && y <= zone.y2;
}

function shouldKeepByClips(x: number, y: number, clips: ClipZone[]): boolean {
    if (clips.length === 0) return true;
    let hasKeep = false;
    let inKeep = false;
    for (const z of clips) {
        if (z.mode === 'keep') {
            hasKeep = true;
            if (!inKeep && isInsideClip(x, y, z)) inKeep = true;
        }
    }
    if (hasKeep && !inKeep) return false;
    for (const z of clips) {
        if (z.mode === 'cut' && isInsideClip(x, y, z)) return false;
    }
    return true;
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

    for (let i = 0; i < chunksCount; i++) {
        let chunkX = buffer[index++];
        chunkX |= (buffer[index++] & 0x7f) << 8;
        if ((buffer[index - 1] & 0x80) !== 0) chunkX = -chunkX;

        let chunkY = buffer[index++];
        chunkY |= (buffer[index++] & 0x7f) << 8;
        if ((buffer[index - 1] & 0x80) !== 0) chunkY = -chunkY;

        const arrowsTypesCount = buffer[index++] + 1;

        for (let j = 0; j < arrowsTypesCount; j++) {
            const type = buffer[index++];
            const typeCount = buffer[index++] + 1;

            for (let k = 0; k < typeCount; k++) {
                const position = buffer[index++];
                const rotation = buffer[index++];

                const localX = position & 0xf;
                const localY = position >> 4;

                const rawX = chunkX * CHUNK_SIZE + localX;
                const rawY = chunkY * CHUNK_SIZE + localY;

                if (clips.length > 0 && !shouldKeepByClips(rawX, rawY, clips)) {
                    continue;
                }

                const globalX = rawX + offsetX;
                const globalY = rawY + offsetY;

                const targetChunkX = Math.floor(globalX / CHUNK_SIZE);
                const targetChunkY = Math.floor(globalY / CHUNK_SIZE);

                const targetX = globalX - targetChunkX * CHUNK_SIZE;
                const targetY = globalY - targetChunkY * CHUNK_SIZE;

                const chunk = map.getOrCreateChunk(targetChunkX, targetChunkY);

                const arrow = chunk.getArrow(targetX, targetY);
                arrow.type = type;
                arrow.rotation = rotation & 0x3;
                arrow.flipped = (rotation & 0x4) !== 0;
            }
        }
    }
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
            const _GameMap =
                patchLoader.getDefinition<typeof GameMap>('GameMap');
            const _save = patchLoader.getDefinition<typeof save>('save');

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

                                const mergedMapInfos = await Promise.all([
                                    fetchMapAsync(mapId),
                                    ...mergeConfigs.map((c) =>
                                        fetchMapAsync(c.id),
                                    ),
                                ]);
                                const mainMapInfo = mergedMapInfos[0];

                                const tempMap = new (
                                    _GameMap.val as new (
                                        isMain: boolean,
                                    ) => GameMap
                                )(false);

                                for (
                                    let i = 0;
                                    i < mergedMapInfos.length;
                                    i++
                                ) {
                                    const mapBytes = decodeBase64ToBytes(
                                        mergedMapInfos[i].data,
                                    );
                                    if (i === 0)
                                        mergeLoadWithOffset(
                                            tempMap,
                                            mapBytes,
                                            0,
                                            0,
                                            mainClips,
                                        );
                                    else
                                        mergeLoadWithOffset(
                                            tempMap,
                                            mapBytes,
                                            mergeConfigs[i - 1].offsetX,
                                            mergeConfigs[i - 1].offsetY,
                                            mergeConfigs[i - 1].clips,
                                        );
                                }

                                const savedData = _save.val(tempMap);
                                mainMapInfo.data = encodeBytesToBase64(
                                    Uint8Array.from(savedData),
                                );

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
