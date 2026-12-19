import type { MapInfo } from '@logic-arrows/game-logic/map-info';
import type { Backend } from '@logic-arrows/utils/backend';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { IPatcher } from '../../Patcher';
import { SaveMode, SaveModeSetting } from '../settings/SaveModeSetting';
import { SaveTitleHook } from './SaveTitleHook';

export const PatchBackend: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addObjectPatch<typeof Backend>(
        'Backend',
        (namespace, original) => {
            namespace.saveMap = async (
                mapInfo: MapInfo,
                newData: string,
            ): Promise<number> => {
                if (SaveModeSetting.value === SaveMode.NEVER) {
                    return -1;
                }
                const savedRevision = SaveTitleHook.getRevision();
                const status = await original.saveMap(mapInfo, newData);
                if (status === 200) {
                    SaveTitleHook.markSaved(savedRevision);
                }
                return status;
            };
        },
    );
};
