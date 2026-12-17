import type { ChatLayout } from '../lib/chat-layout';
import { t } from '../locales/common';
import { SegmentedTabs } from './segmented-tabs';
import styles from './chat-layout-choice.module.scss';

export function ChatLayoutSample({
  layout,
  size,
  children,
}: {
  layout: ChatLayout;
  size: number;
  children: string;
}) {
  return (
    <p className={styles.sample} data-layout={layout} style={{ fontSize: size }}>
      {children}
    </p>
  );
}

export function ChatLayoutChoice({
  value,
  onChange,
}: {
  value: ChatLayout;
  onChange: (layout: ChatLayout) => void;
}) {
  return (
    <SegmentedTabs<ChatLayout>
      choice
      label={t('messageLayout')}
      value={value}
      onChange={onChange}
      options={[
        { value: 'bubble', label: t('bubbleLayout') },
        { value: 'flow', label: t('flowLayout') },
      ]}
    />
  );
}
