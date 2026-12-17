import { I18nText } from '@logic-arrows/lang/i18n-text';
import { type KeyBindHint, Plugin, PluginPriority } from '../core/Plugin';
import { PatchArrow } from './patches/PatchArrow';
import { PatchBackend } from './patches/PatchBackend';
import { PatchChunk } from './patches/PatchChunk';
import { PatchChunkUpdates } from './patches/PatchChunkUpdates';
import { PatchGame } from './patches/PatchGame';
import { PatchGameMap } from './patches/PatchGameMap';
import { PatchGameRender } from './patches/PatchGameRender';
import { PatchLangSettings } from './patches/PatchLangSettings';
import { PatchLoad } from './patches/PatchLoad';
import { PatchLoadShader } from './patches/PatchLoadShader';
import { PatchPlayerArrowActions } from './patches/PatchPlayerArrowActions';
import { PatchPlayerControls } from './patches/PatchPlayerControls';
import { PatchPlayerUI } from './patches/PatchPlayerUI';
import { PatchSave } from './patches/PatchSave';
import { PatchUIControlsHint } from './patches/PatchUIControlsHint';
import { EnableSnapshotsSetting } from './settings/performance/EnableSnapshotsSetting';
import { GraphEngineSetting } from './settings/performance/GraphEngineSetting';
import { DebugModeSetting } from './settings/tools/DebugModeSetting';
import { EnableBreakpointSetting } from './settings/tools/EnableBreakpointSetting';
import { StaticSeedSetting } from './settings/tools/StaticSeedSetting';

const Patches = [
    PatchArrow,
    PatchChunk,
    PatchChunkUpdates,
    PatchGame,
    PatchGameMap,
    PatchGameRender,
    PatchLangSettings,
    PatchLoad,
    PatchLoadShader,
    PatchPlayerArrowActions,
    PatchPlayerControls,
    PatchPlayerUI,
    PatchSave,
    PatchUIControlsHint,
    PatchBackend,
];

const Settings = [
    GraphEngineSetting,
    EnableSnapshotsSetting,

    DebugModeSetting,
    EnableBreakpointSetting,
    StaticSeedSetting,
];

export const TickRewindLocale = new I18nText(
    'tick rewind',
    'откат тика',
    'відкат тику',
    'адкат тыку',
    'retour du tick',
);

export const SelectAllLocale = new I18nText(
    'select all',
    'выделить всё',
    'виділити все',
    'вылучыць усё',
    'tout sélectionner',
);

const KeyBindHints: KeyBindHint[] = [
    {
        keys: ['Shift', 'Enter'],
        showOn: ['free'],
        description: TickRewindLocale,
    },
    {
        keys: ['Ctrl', 'Enter'],
        showOn: ['free'],
        description: TickRewindLocale,
    },
    {
        keys: ['Ctrl', 'A'],
        showOn: ['free'],
        description: SelectAllLocale,
    },
];

export const CorePlugin = new Plugin(
    'graphdlc-core',
    {
        name: 'GraphDLC Core',
        priority: PluginPriority.MEDIUM,
        dependencies: [],
        disabled: true,
        defaultEnabled: true,
    },
    {
        patches: Patches,
        settings: Settings,
        keyBindHints: KeyBindHints,
    },
);
