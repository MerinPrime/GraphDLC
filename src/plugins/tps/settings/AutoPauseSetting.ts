import { I18nText } from '@logic-arrows/lang/i18n-text';
import { OtherSettingGroup } from 'src/core/settings/groups/OtherGroup';
import { BoolSetting } from 'src/core/settings/types/BoolSetting';

const NameLocale = new I18nText(
    'Auto Pause',
    'Автопауза',
    'Автопауза',
    'Аўтапаўза',
    'Pause automatique',
);

const DescriptionLocale = new I18nText(
    'Automatically pause the game when switching tabs',
    'Автоматически ставить игру на паузу при сворачивании вкладки',
    'Автоматично ставити гру на паузу при згортанні вкладки',
    'Аўтаматычна ставіць гульню на паўзу пры згортванні ўкладкі',
    'Mettre le jeu en pause automatiquement lors du changement d’onglet',
);

export const AutoPauseSetting = new BoolSetting('AutoPause', true, {
    name: NameLocale,
    description: DescriptionLocale,
    isMapSetting: false,
    group: OtherSettingGroup,
    order: 2,
});
