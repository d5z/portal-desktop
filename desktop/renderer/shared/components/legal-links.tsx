import { t } from '../locales/common';
import styles from './legal-links.module.scss';

export const privacyPolicyUrl = 'https://www.meetbeing.cn/privacy';

export const legalDocuments = [
  { key: 'userAgreement', url: 'https://www.meetbeing.cn/terms', icon: 'chat-file' },
  { key: 'privacyPolicy', url: privacyPolicyUrl, icon: 'lucide-shield-check' },
] as const;

export function LegalLinks() {
  return (
    <div className={styles.links}>
      {legalDocuments.map(({ key, url }) => (
        <a key={key} href={url} target="_blank" rel="noopener noreferrer">
          {t(key)}
        </a>
      ))}
    </div>
  );
}
