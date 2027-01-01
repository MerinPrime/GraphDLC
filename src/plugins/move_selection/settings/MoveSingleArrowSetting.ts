import { I18nText } from '@logic-arrows/lang/i18n-text';
import { OtherSettingGroup } from 'src/core/settings/groups/OtherGroup';
import { BoolSetting } from 'src/core/settings/types/BoolSetting';

const NameLocale = new I18nText(
    'Move Single Arrow with Ctrl',
    'Передвижение одной стрелочки (Ctrl)',
    'Пересування однієї стрілочки (Ctrl)',
    'Перамяшчэнне адной стрэлачкі (Ctrl)',
    'Déplacer une seule flèche (Ctrl)',
);

const DescriptionLocale = new I18nText(
    'Allow moving an unselected arrow with Ctrl + LMB',
    'Разрешить передвигать невыделенную стрелочку с помощью Ctrl + ЛКМ',
    'Дозволити пересувати невиділену стрілочку за допомогою Ctrl + ЛКМ',
    'Дазволіць перамяшчаць невыдзеленую стрэлачку з дапамогай Ctrl + ЛКМ',
    'Autoriser le déplacement d’une flèche non sélectionnée avec Ctrl + clic gauche',
);

export const MoveSingleArrowSetting = new BoolSetting(
    'MoveSingleArrow',
    false,
    {
        name: NameLocale,
        description: DescriptionLocale,
        reloadOnChange: false,
        isMapSetting: false,
        group: OtherSettingGroup,
        order: 3,
    },
);
