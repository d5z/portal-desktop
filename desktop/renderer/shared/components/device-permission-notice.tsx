import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { DeviceNotice } from '../../../shared/devices';
import { listSeparator } from '../../../shared/i18n';
import { t } from '../locales/activity';
import { t as common } from '../locales/common';
import { t as deviceName } from '../locales/device-names';
import { WorkIcon } from '../icons/work-icon';
import styles from './device-permission-notice.module.scss';

type Notice = Exclude<DeviceNotice, { kind: 'enabled' }>;
type Target = { kind: Notice['kind']; id: string; scene?: string };
const sameTarget = (a: Target, b: Target) =>
  a.kind === b.kind && a.id === b.id && a.scene === b.scene;

const Notices = createContext<{
  rows: Notice[];
  open(): void;
  close(row: Notice): void;
} | null>(null);

// A task can start before its transcript is opened. Keep notices with the
// local permission subject and execution, outside persisted message content.
export function DeviceNotices({
  scope,
  subscribe,
  open,
  children,
}: {
  scope: string;
  subscribe?: (listener: (notice: DeviceNotice) => void) => () => void;
  open(): void;
  children: ReactNode;
}) {
  const [rows, setRows] = useState<Notice[]>([]);
  useEffect(() => {
    setRows([]);
    if (!scope) return;
    return subscribe?.((event) => {
      setRows((current) => {
        if (event.kind === 'enabled') {
          return current.flatMap((row) => {
            const disabled = row.disabled.filter((cap) => cap !== event.capability);
            return disabled.length ? [{ ...row, disabled }] : [];
          });
        }
        return [...current.filter((row) => !sameTarget(row, event)), event];
      });
    });
  }, [scope, subscribe]);
  const value = useMemo(
    () => ({
      rows,
      open,
      close: (row: Notice) => setRows((current) => current.filter((item) => item !== row)),
    }),
    [rows, open],
  );
  return <Notices.Provider value={value}>{children}</Notices.Provider>;
}

export function DevicePermissionNotice(target: Target) {
  const context = useContext(Notices);
  const row = context?.rows.find((item) => sameTarget(item, target));
  if (!context || !row) return null;
  return (
    <div className={styles.notice} role="status" data-device-notice={row.kind}>
      <span>
        {t('deviceSwitchOff', {
          devices: row.disabled.map((cap) => deviceName(cap)).join(listSeparator),
        })}
      </span>
      <button type="button" onClick={context.open}>
        {t('openDevicePermissions')}
      </button>
      <button type="button" aria-label={common('close')} onClick={() => context.close(row)}>
        <WorkIcon name="close" width="14" height="14" />
      </button>
    </div>
  );
}
