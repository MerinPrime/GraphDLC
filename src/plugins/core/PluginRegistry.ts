import { ConnectionsPlugin } from '../connections';
import { DarkThemePlugin } from '../dark_theme';
import { DeveloperPlugin } from '../developer';
import { CorePlugin } from '../graphdlc';
import { MoveSelectionPlugin } from '../move_selection';
import { NewSavePlugin } from '../new_save';
import { OptimizeSelectionPlugin } from '../opt_selection';
import { PasteFormatsPlugin } from '../paste_formats';
import { PathPlugin } from '../path';
import { PluginsPlugin } from '../plugins';
import { PowerPlugin } from '../power';
import { QoLUnsafePlugin } from '../qol_unsafe';
import { ScreenshotPlugin } from '../screenshot_region';
import { SelectionTipPlugin } from '../selection_tip';
import { SettingsPlugin } from '../settings';
import { TPSPlugin } from '../tps';
import { UndoRedoHighlightPlugin } from '../undo_redo_highlight';
import { VisualSelectionPlugin } from '../visual_selection';
import { ZoomPreventPlugin } from '../zoom_prevent';
import type { Plugin } from './Plugin';

export const PluginRegistry: Plugin[] = [
    CorePlugin,
    PluginsPlugin,
    ConnectionsPlugin,
    PathPlugin,
    PowerPlugin,
    DarkThemePlugin,
    DeveloperPlugin,
    TPSPlugin,
    SelectionTipPlugin,
    SettingsPlugin,
    NewSavePlugin,
    PasteFormatsPlugin,

    OptimizeSelectionPlugin,
    MoveSelectionPlugin,
    VisualSelectionPlugin,
    ScreenshotPlugin,
    ZoomPreventPlugin,
    UndoRedoHighlightPlugin,
    QoLUnsafePlugin,
];
