import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { t } from '../locales/intelligent-ui';
import { CodeClipboard } from '../components/clipboard';
import type { AppSelections } from './surfaces';
import { useUIToast } from './feedback';
import {
  applyUIChanges,
  evaluate,
  reconcileState,
  reconcileUpdatedState,
  type UIDocument,
  type UINode,
  type Value,
} from './runtime';
import { loadUIState, rememberUIState, saveUIState } from './storage';
import { displayValue } from './visuals';

export interface UIActions {
  onActivate?: () => void;
  onEdit?: () => void;
  storageKey?: string;
  onContinue?: (text: string) => void;
  onRepair?: (text: string) => void;
  onSnapshot?: (
    text: string,
    values?: Record<string, Value>,
    apps?: AppSelections,
    active?: boolean,
  ) => void;
  submitDisabled?: boolean;
}

export type UIDocumentProps = UIActions & {
  embedded?: boolean;
  doc: UIDocument;
  onEvent?: (key: string, value: Value) => void;
};

export function useDocumentState({
  doc,
  storageKey,
  onContinue,
  onEdit,
  onSnapshot,
  submitDisabled,
  onEvent,
  embedded = false,
}: UIDocumentProps) {
  const copyText = useContext(CodeClipboard);
  const { notify, toast } = useUIToast();
  const [snapshot, setSnapshot] = useState({ doc, values: { ...doc.state } });
  const [actionStatus, setActionStatus] = useState('');
  const appSelections = useRef<AppSelections>({});
  const appIds: string[] = [];
  const findApps = (nodes: UINode[]) => {
    for (const node of nodes) {
      if (node.type === 'app') appIds.push(node.id);
      if (node.children) findApps(node.children);
    }
  };
  findApps(doc.body);
  const currentApps = () =>
    Object.fromEntries(
      appIds.filter((id) => appSelections.current[id]).map((id) => [id, appSelections.current[id]]),
    );
  const touched = useRef(new Set<string>()),
    loaded = useRef(false);
  const latest = useRef(snapshot.values);
  let values = snapshot.values;
  if (snapshot.doc !== doc) {
    // A Worker owns its live state. Only streamed declarative documents retain local choices.
    values = embedded
      ? { ...doc.state }
      : reconcileUpdatedState(doc, snapshot.doc, values, touched.current);
    setSnapshot({ doc, values });
  }
  latest.current = values;
  useEffect(() => {
    let active = true;
    if (!storageKey) return;
    // When a live message receives its persisted identity, migrate the current values.
    if (loaded.current) {
      void saveUIState(storageKey, latest.current);
      return;
    }
    void loadUIState(storageKey).then((saved) => {
      if (!active) return;
      loaded.current = true;
      if (saved)
        setSnapshot((prev) => {
          const merged = { ...saved };
          for (const key of touched.current) merged[key] = prev.values[key];
          return { doc: prev.doc, values: reconcileState(prev.doc, merged) };
        });
    });
    return () => {
      active = false;
    };
  }, [storageKey]);
  useEffect(() => {
    if (!storageKey || !loaded.current) return;
    rememberUIState(storageKey, values);
    const timer = setTimeout(() => void saveUIState(storageKey, latest.current), 300);
    return () => clearTimeout(timer);
  }, [storageKey, values]);
  useEffect(() => {
    if (!storageKey) return;
    const save = () => {
      if (loaded.current) void saveUIState(storageKey, latest.current);
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', save);
    return () => {
      save();
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', save);
    };
  }, [storageKey]);
  const summary = (next: Record<string, Value>) => {
    const labels = new Map<string, string>();
    const visit = (nodes: UINode[]) => {
      for (const n of nodes) {
        if (n.bind && n.label) labels.set(n.bind, n.label);
        for (const item of n.items || []) if (item.bind) labels.set(item.bind, item.label);
        if (n.children) visit(n.children);
      }
    };
    visit(doc.body);
    return t('currentSelection', {
      title: doc.title,
      value: Object.entries(next)
        .map(([k, v]) => `${labels.get(k) || k}: ${displayValue(v)}`)
        .join('\n'),
    });
  };
  const publish = useEffectEvent(() => onSnapshot?.(summary(values), values, currentApps()));
  useEffect(() => {
    publish();
  }, [values, doc]);
  const update = (key: string, value: Value) => {
    touched.current.add(key);
    const next = { ...reconcileState(doc, latest.current), [key]: value };
    latest.current = next;
    setSnapshot({ doc, values: next });
    if (storageKey) rememberUIState(storageKey, next);
    onSnapshot?.(summary(next), next, currentApps());
    onEvent?.(key, value);
  };
  function step(node: UINode, direction: -1 | 1) {
    const current = Number(latest.current[node.bind!]);
    const next = Number((current + direction * (node.step ?? 1)).toPrecision(12));
    update(node.bind!, direction < 0 ? Math.max(node.min!, next) : Math.min(node.max!, next));
  }
  // Hidden actions (including inactive tabs) cannot provide a way back to chat.
  const hasVisibleContinue = (nodes: UINode[]): boolean =>
    nodes.some((n) => {
      if (n.when !== undefined && evaluate(n.when, values) !== true) return false;
      if (n.type === 'button' && n.action === 'continue') return true;
      const children =
        n.type === 'tabs'
          ? n.children?.filter((child) => child.id === values[n.bind!])
          : n.children;
      return !!children && hasVisibleContinue(children);
    });
  const fallbackContinue =
    !embedded &&
    !submitDisabled &&
    !!(onEdit || (onContinue && (Object.keys(values).length > 0 || appIds.length > 0))) &&
    !hasVisibleContinue(doc.body);
  const continueWithSelections = () => {
    if (submitDisabled || (!onEdit && !onContinue)) return;
    const apps = currentApps();
    const text = [
      summary(latest.current),
      ...Object.values(apps).map((app) =>
        t('currentSelection', {
          title: app.title,
          value: Object.entries(app.values)
            .map(([key, value]) => `${key}: ${displayValue(value)}`)
            .join('\n'),
        }),
      ),
    ].join('\n\n');
    onSnapshot?.(text, latest.current, apps);
    if (onEdit) onEdit();
    else onContinue?.(t('continueWithSelection', { text }));
  };
  async function action(n: UINode) {
    if (n.action === 'set') {
      try {
        const next = applyUIChanges(doc, latest.current, n.changes!);
        for (const key of Object.keys(n.changes!)) touched.current.add(key);
        latest.current = next;
        setSnapshot({ doc, values: next });
        if (storageKey) rememberUIState(storageKey, next);
        onSnapshot?.(summary(next), next, currentApps());
        for (const key of Object.keys(n.changes!)) onEvent?.(key, next[key]);
        setActionStatus('');
      } catch (error) {
        setActionStatus(error instanceof Error ? error.message : t('actionFailed'));
      }
      return;
    }
    if (n.action === 'event') {
      onEvent?.(n.id, evaluate(n.value, values));
      return;
    }
    if (n.action === 'reset') {
      for (const key of Object.keys(doc.state)) touched.current.add(key);
      latest.current = { ...doc.state };
      setSnapshot({ doc, values: latest.current });
      onSnapshot?.(summary(latest.current), latest.current, currentApps());
      return;
    }
    const text = n.value === undefined ? summary(values) : displayValue(evaluate(n.value, values));
    if (n.action === 'continue') {
      onContinue?.(n.value === undefined ? text : `${text}\n\n${summary(values)}`);
      setActionStatus(t('addedToDraftEditBeforeSending'));
    } else {
      try {
        await copyText(text);
        notify(t('copied'), true);
      } catch {
        notify(t('copyFailedTryAgain'));
      }
    }
  }

  function updateAppSelection(
    id: string,
    title: string,
    text: string,
    selection?: Record<string, Value>,
  ) {
    appSelections.current[id] = { title, values: { ...selection } };
    onSnapshot?.(`${summary(latest.current)}\n\n${text}`, latest.current, currentApps());
  }

  return {
    values,
    update,
    step,
    action,
    actionStatus,
    toast,
    fallbackContinue,
    continueWithSelections,
    updateAppSelection,
  };
}
