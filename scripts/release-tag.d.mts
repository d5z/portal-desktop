interface ReleaseTag {
  tag: string;
  version: string;
  base: string;
  channel: 'stable' | 'beta' | 'rc';
}
export function parseReleaseTag(tag: string, expectedBase?: string): ReleaseTag;
export function githubMigration(tag: string): ReleaseTag;
export function buildRelease(): ReleaseTag;
export function useLocalMacSigning(): boolean;
