import { I18nText } from '@logic-arrows/lang/i18n-text';
import { ConnectionsPlugin } from '../connections';
import { LmbLocale } from '../core/KeybindsLocales';
import { type KeyBindHint, Plugin, PluginPriority } from '../core/Plugin';
import { CorePlugin } from '../graphdlc';
import { PatchPlayerArrowActions } from './patches/PatchPlayerArrowActions';
import { PatchPlayerControls } from './patches/PatchPlayerControls';

const Patches = [PatchPlayerControls, PatchPlayerArrowActions];

const SelectPathLocale = new I18nText(
    'select path nodes',
    'выделить ноды пути',
    'виділити ноди шляху',
    'вылучыць ноды шляху',
    'sélectionner les nœuds du chemin',
);

const TiledPasteLocale = new I18nText(
    'tiled paste',
    'тайловая вставка',
    'тайлова вставка',
    'тайлавая ўстаўка',
    'collage en mosaïque',
);

const TightTiledPasteLocale = new I18nText(
    'diagonal tiled paste',
    'диагональная тайловая вставка',
    'діагональна тайлова вставка',
    'дыяганальная тайлавая ўстаўка',
    'collage en mosaïque diagonal',
);

const KeyBindHints: KeyBindHint[] = [
    {
        keys: ['Ctrl', 'Alt', LmbLocale],
        showOn: ['free'],
        description: SelectPathLocale,
    },
    {
        keys: ['Ctrl', LmbLocale],
        showOn: ['arrow'],
        description: TiledPasteLocale,
    },
    {
        keys: ['Ctrl', 'Shift', LmbLocale],
        showOn: ['arrow'],
        description: TightTiledPasteLocale,
    },
];

export const QoLUnsafePlugin = new Plugin(
    'graphdlc-qol-unsafe',
    {
        name: 'GraphDLC QoL Unsafe',
        priority: PluginPriority.LOW,
        dependencies: [CorePlugin, ConnectionsPlugin],
        defaultEnabled: true,
    },
    {
        patches: Patches,
        keyBindHints: KeyBindHints,
    },
);
