import { Plugin, PluginPriority } from '../core/Plugin';
import { CorePlugin } from '../graphdlc';
import { PatchGame } from './patches/PatchGame';
import { PatchPlayerControls } from './patches/PatchPlayerControls';
import { PatchPlayerUI } from './patches/PatchPlayerUI';
import { PatchSpeedController } from './patches/PatchSpeedController';
import { AutoPauseSetting } from './settings/AutoPauseSetting';
import { TargetFPSSetting } from './settings/TargetFPSSetting';
import { TPSOverloadSetting } from './settings/TPSOverloadSetting';

const Patches = [
    PatchGame,
    PatchPlayerControls,
    PatchPlayerUI,
    PatchSpeedController,
];
const Settings = [AutoPauseSetting, TargetFPSSetting, TPSOverloadSetting];

export const TPSPlugin = new Plugin(
    'graphdlc-tps',
    {
        name: 'GraphDLC TPS',
        priority: PluginPriority.LOW,
        dependencies: [CorePlugin],
        defaultEnabled: true,
    },
    {
        patches: Patches,
        settings: Settings,
    },
);
