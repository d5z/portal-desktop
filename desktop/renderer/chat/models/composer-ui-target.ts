import { t } from '../../locales/chat';
import {
  evaluate,
  type UIDocument,
  type UINode,
  type Value,
} from '../../shared/intelligent-ui/runtime';

function short(text: string) {
  const letters = Array.from(text.trim().replace(/\s+/g, ' '));
  return letters.length > 20 ? letters.slice(0, 20).join('') + '…' : letters.join('');
}

/** Render only labeled controls in the active view. Snapshots also contain
 * internal state and embedded apps whose controls are not part of this document. */
export function composerUITarget(snapshot?: string) {
  if (!snapshot) return;
  let target: { title: string; document?: UIDocument; values?: Record<string, Value> };
  try {
    target = JSON.parse(snapshot);
  } catch {
    return;
  }
  if (typeof target?.title !== 'string' || !target.title) return;
  const { title, document, values = {} } = target;
  const fields = new Set<string>();
  const edited: string[] = [],
    defaults: string[] = [];
  function add(key: string, label?: string, value?: Value) {
    if (fields.has(key) || !label?.trim() || !String(value ?? '').trim()) return;
    fields.add(key);
    const entries = values[key] === document?.state?.[key] ? defaults : edited;
    entries.push(short(label) + ' ' + short(String(value)));
  }
  function visit(nodes: UINode[]) {
    for (const node of nodes) {
      if (edited.length >= 3) return;
      if (node.when !== undefined && evaluate(node.when, values) !== true) continue;
      const { bind, type, children, label } = node;
      if (type === 'text' && node.value && typeof node.value === 'object' && 'state' in node.value)
        add(node.value.state, label, evaluate(node.value, values));
      if (bind) {
        const value = values[bind];
        if (type === 'tabs') {
          visit(children?.filter((child) => child.id === value) ?? []);
          continue;
        }
        if (type === 'choice' || type === 'diagram') {
          const options = type === 'choice' ? node.items : node.parts;
          add(bind, label, options?.find((item) => item.id === value)?.label);
        } else if (type === 'toggle') {
          if (value === true) add(bind, label, t('interfaceOptionSelected'));
        } else if (['stepper', 'number', 'slider', 'input', 'segmented', 'select'].includes(type)) {
          add(bind, label, value);
        }
      }
      if ((type === 'checklist' || type === 'timeline') && node.checkable !== false)
        for (const item of node.items || []) {
          if (item.bind && values[item.bind] === true)
            add(item.bind, item.label, t('interfaceOptionSelected'));
        }
      if (children) visit(children);
    }
  }
  visit(document?.body ?? []);
  return { title, selection: [...edited, ...defaults].slice(0, 3).join(' · ') };
}
