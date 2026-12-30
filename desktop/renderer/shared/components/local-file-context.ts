import { createContext } from 'react';

export type SnapshotForSource = (source: string) => string | undefined;

// Keep the viewer and its links on the same context across component hot updates.
export const LocalFileAction = createContext<
  ((path: string, snapshotUrl?: string, snapshotForSource?: SnapshotForSource) => void) | undefined
>(undefined);
export const LocalFilePreviewOpen = createContext(false);
export const LocalFileDirectory = createContext<string | undefined>(undefined);
