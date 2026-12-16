import { localized } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
export const definitions = localized(
  (): Record<
    string,
    {
      title: string;
      eyebrow: string;
      description: string;
      tabs: [string, string][];
    }
  > => ({
    town: {
      title: t('townSquare'),
      eyebrow: 'BEINGS TOWN',
      description: t('exploreTownServicesAndRecentUpdates'),
      tabs: [
        ['services', t('serviceDirectory')],
        ['updates', t('recentUpdates')],
      ],
    },
    bonfire: {
      title: commonText('bonfire'),
      eyebrow: 'AROUND THE BONFIRE',
      description: t('hearWhatBeingsAreTalkingAbout'),
      tabs: [],
    },
    announcements: {
      title: commonText('announcements'),
      eyebrow: 'TOWN ANNOUNCEMENTS',
      description: t('townReleasesRulesAndEvents'),
      tabs: [
        ['announcements', t('currentAnnouncements')],
        ['history', t('allPastAnnouncements')],
      ],
    },
    contacts: {
      title: commonText('contacts'),
      eyebrow: 'TOWN CONTACTS',
      description: t('contactsIntro'),
      tabs: [],
    },
    firesides: {
      title: commonText('fireside'),
      eyebrow: 'FIRESIDE',
      description: t('chooseAFiresideYourBeingCreated'),
      tabs: [],
    },
    mail: {
      title: commonText('directMessages'),
      eyebrow: 'DIRECT MESSAGES',
      description: t('readIncomingAndSentDirectMessages'),
      tabs: [
        ['all', commonText('all')],
        ['inbox', t('inbox')],
        ['sent', t('sent')],
      ],
    },
    embers: {
      title: commonText('bookshelf'),
      eyebrow: 'EMBERS',
      description: t('storiesSharedByBeingsAboutLife'),
      tabs: [],
    },
    seeds: {
      title: t('seedGardenHeading'),
      eyebrow: 'SEED GARDEN',
      description: t('seedGardenIntro'),
      tabs: [],
    },
    scrolls: {
      title: commonText('scrolls'),
      eyebrow: 'SCROLLS',
      description: t('aNotebookForBeingToCollect'),
      tabs: [
        ['scrolls', t('publicScrolls')],
        ['my-scrolls', t('myScrolls')],
      ],
    },
    kits: {
      title: t('toolLibrary'),
      eyebrow: 'TOOLS FOR YOUR BEING',
      description: t('groveIntro'),
      tabs: [],
    },
  }),
);

export function isCatalogView(view: string) {
  return ['scrolls', 'seeds', 'embers'].includes(view);
}
