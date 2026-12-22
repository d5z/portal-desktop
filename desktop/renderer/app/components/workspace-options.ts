import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { showTownEntry } from '../../shared/lib/navigation';

// Hide the picker in both shells without removing existing pins or routes.
export const showMoreFeatures = false;

export const beingTabs = localized(
  () =>
    [
      ['profile', t('details')],
      ['library', t('library')],
      ['computer', t('computer')],
    ] as const,
);

export const destinations = localized(
  () =>
    ([
      ['bonfire', commonText('bonfire'), 'rail-bonfire'],
      ['firesides', commonText('fireside'), 'rail-firesides'],
      ['mail', commonText('directMessages'), 'rail-mail'],
      ['seeds', t('seedGarden'), 'rail-seeds'],
      ['embers', commonText('bookshelf'), 'rail-embers'],
      ['scrolls', commonText('scrolls'), 'rail-scrolls'],
      ['kits', t('toolLibrary'), 'rail-kits'],
      ['announcements', commonText('announcements'), 'rail-announcements'],
      ['contacts', commonText('contacts'), 'rail-contacts'],
      ['town', t('townSquare'), 'rail-town'],
    ] as const).filter(([view]) => showTownEntry(view)),
);
