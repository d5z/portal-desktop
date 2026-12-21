import { t } from '../locales/common';
import type { ReactNode } from 'react';
import logo from '../../../../resources/branding/logo.png';
import logoWhite from '../../../../resources/branding/logo-white.png';

export function StartupScreen({
  message,
  label = message,
  loading = true,
  desktopStartup = false,
  hidden = false,
  children,
}: {
  message: string;
  label?: string;
  loading?: boolean;
  desktopStartup?: boolean;
  hidden?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      id={desktopStartup ? 'startup-screen' : undefined}
      className={desktopStartup ? 'startup-screen' : 'startup-screen startup-overlay'}
      aria-busy={loading}
      aria-label={label}
      hidden={hidden}
    >
      <div className="startup-content">
        <img className="town-logo-light" src={logo} alt={t('beingBrand')} width={56} height={56} />
        <img
          className="town-logo-dark"
          src={logoWhite}
          alt={t('beingBrand')}
          width={56}
          height={56}
        />
        <span
          id={desktopStartup ? 'startup-spinner' : undefined}
          className="startup-spinner"
          aria-hidden="true"
          hidden={!loading}
        />
        <p id={desktopStartup ? 'startup-message' : undefined} role={loading ? 'status' : 'alert'}>
          {message}
        </p>
        {children}
      </div>
    </section>
  );
}
