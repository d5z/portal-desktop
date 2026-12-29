import { createContext, type ComponentType } from 'react';

export const FeishuPersonalSlot = createContext<ComponentType<{
  scene: string;
  reference?: string;
}> | null>(null);
