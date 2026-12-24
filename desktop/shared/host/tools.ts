export interface KitTool {
  name: string;
  description: string;
  params?: unknown;
}

export interface KitLibrary {
  directory: string;
  enabled: boolean;
  kits: LocalKit[];
  configPath?: string;
}

export interface KitInstallPlan {
  ticket: string;
  name: string;
  version: string;
  description: string;
  tools: number;
  command: string[];
  environment: { name: string; description: string; required: boolean }[];
  dependency: 'none' | 'npm' | 'python';
  sha256: string;
  notes: string;
}

export interface KitInstallInput {
  ticket: string;
  environment: Record<string, string>;
}

export interface LocalApp {
  id: string;
  name: string;
  path: string;
  exists: boolean;
}

export interface LocalKit {
  installSource?: { sourceId?: string; releaseId?: string; sha256: string };
  name: string;
  version: string;
  description: string;
  directory: string;
  command: string[];
  tools: KitTool[];
  compatible: boolean;
  eager: boolean;
  problem?: string;
}

export type LocalToolKind = 'kit' | 'custom';
export interface LocalToolPermission {
  kind: LocalToolKind;
  name: string;
  directory?: string;
  version?: string;
  choice: { id: string; revision: number; enabled: boolean };
  available: boolean;
  tools: (Pick<KitTool, 'name' | 'description'> & { enabled?: boolean })[];
}

export interface LocalToolInventory {
  being: string;
  items: LocalToolPermission[];
}

export interface ToolLibraryAPI {
  localToolPermissions?(kind: LocalToolKind): Promise<LocalToolInventory>;
  setLocalToolEnabled?(
    kind: LocalToolKind,
    id: string,
    revision: number,
    enabled: boolean,
    tools?: string[],
  ): Promise<LocalToolInventory>;
  /** Only an explicitly approved task summary can be sent to the originating chat. */
  openSkydive?(scope: string): Promise<string | null>;
  localApps?(): Promise<LocalApp[]>;
  associateApp?(entry: { id: string; name: string }): Promise<boolean>;
  unlinkApp?(id: string): Promise<void>;
  localKits(): Promise<KitLibrary>;
  deleteKit(name: string): Promise<{ deleted: boolean; name: string }>;
  importKit(): Promise<{ installed: boolean; name?: string }>;
  prepareKit(id: string, releaseId?: string): Promise<KitInstallPlan>;
  installKit(input: KitInstallInput): Promise<{ name: string; tools: number; message: string }>;
  discardKit(ticket: string): Promise<void>;
  openKits(): Promise<void>;
}
