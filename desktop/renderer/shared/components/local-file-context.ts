import { createContext } from 'react';

// Keep the viewer and its links on the same context across component hot updates.
export const LocalFileAction = createContext<((path: string) => void) | undefined>(undefined);
export const LocalFilePreviewOpen = createContext(false);
export const LocalFileDirectory = createContext<string | undefined>(undefined);
