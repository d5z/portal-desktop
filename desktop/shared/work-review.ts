import type { WorkChatSource, WorkDeliveryFile } from './work';

export interface DeliveryItem {
  id: string;
  name: string;
  required: boolean;
  destination: string;
  bundle?: string;
  retired?: boolean;
}

export type DeliveryContent =
  | { kind: 'text'; text: string; sha256: string }
  | { kind: 'file'; file: WorkDeliveryFile; projectId: string; directory: string }
  | { kind: 'link'; url: string; fixed: false }
  | { kind: 'reference'; taskId: string; versionId: string };

export interface DeliveryVersion {
  id: string;
  itemId: string;
  number: number;
  planVersion: number;
  agreement?: { name: string; destination: string; required: boolean; bundle?: string };
  materials: string[];
  at: number;
  actor: 'user' | 'being';
  resultId?: string;
  runId?: string;
  source?: WorkChatSource;
  staged?: boolean;
  content: DeliveryContent;
}

export interface DeliveryCheck {
  id: string;
  name: string;
  criterion: string;
  evidence: string;
  required: boolean;
  itemIds: string[];
  version: number;
  assessor?: 'user' | 'being';
  expectedTool?: string;
  expectedOutput?: string;
  history?: { version: number; name: string; criterion: string; evidence: string; required: boolean; itemIds: string[]; at: number }[];
  request?: { versions: string[]; planVersion: number; materials: string[]; at: number };
}

export type ReviewVerdict = 'pass' | 'fail' | 'unverified';
export const reviewVerdictLabels: Record<ReviewVerdict, string> = { pass: '通过', fail: '未通过', unverified: '未核实' };

export interface DeliveryVerdict {
  id: string;
  checkId: string;
  checkVersion: number;
  versions: string[];
  planVersion: number;
  materials: string[];
  verdict: ReviewVerdict;
  evidence: string;
  method: 'human' | 'tool';
  evidenceResultId?: string;
  location?: string;
  actor: 'user' | 'being';
  at: number;
  carriedFrom?: string;
}

export interface DeliveryAdoption {
  id: string;
  itemId: string;
  versionId: string;
  purpose: string;
  basis: string;
  actor: 'user';
  at: number;
  replaces?: string;
  exception?: string;
}

export interface WorkReview {
  revision: number;
  items: DeliveryItem[];
  versions: DeliveryVersion[];
  checks: DeliveryCheck[];
  verdicts: DeliveryVerdict[];
  adoptions: DeliveryAdoption[];
  requests: { id: string; fingerprint: string }[];
}

export type WorkReviewView = Omit<WorkReview, 'requests' | 'versions'> & {
  versions: (Omit<DeliveryVersion, 'content'> & { kind: DeliveryContent['kind'] })[];
};

export interface FocusQuestion {
  kind: 'decision' | 'review';
  id: string;
  title: string;
  text: string;
  reason: string;
  at: number;
  taskId?: string;
  delegationId?: string;
  source?: WorkChatSource;
  deferred?: boolean;
  until?: number;
}
export interface WorkFocus {
  questions: FocusQuestion[];
  changes: { id: string; taskId: string; title: string; detail: string; at: number; read: boolean }[];
  watches: { taskId: string; title: string; at: number }[];
}

export interface WorkDeliverySummary {
  taskId: string;
  title: string;
  items: { id: string; name: string; adopted?: number; candidate?: number; missing: boolean }[];
}

export const workReviewPlanVersion = (item: { planHistory?: { version: number }[] }) => item.planHistory?.at(-1)?.version || 1;
export const workReviewMaterials = (item: { materials?: { id: string; at: number }[] }) =>
  (item.materials || []).map(row => row.id + ':' + row.at).sort();
export const sameReviewVersions = (left: string[], right: string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

export function currentDeliveryVerdict(review: Pick<WorkReview, 'verdicts'>, check: DeliveryCheck, versions: string[], planVersion: number, materials: string[]) {
  const verdict = review.verdicts.filter(row => row.checkId === check.id && sameReviewVersions(row.versions, versions)).at(-1);
  return verdict?.checkVersion === check.version && verdict.planVersion === planVersion && sameReviewVersions(verdict.materials, materials) ? verdict : undefined;
}

export function deliveryItemVersions(review: WorkReview, item: DeliveryItem) {
  const versions = review.versions.filter(version => version.itemId === item.id);
  const adoption = review.adoptions.filter(row => row.itemId === item.id).at(-1);
  return { versions, adoption, adopted: versions.find(row => row.id === adoption?.versionId) };
}
