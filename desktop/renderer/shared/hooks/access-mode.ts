import { createContext } from 'react';
import type { AccessMode } from '../../../shared/security';

interface ModeState {
  current?: AccessMode;
  busy: boolean;
  unavailable: boolean;
  change(full: boolean, approval?: string): void;
}
export const AccessModeContext = createContext<ModeState | null>(null);
