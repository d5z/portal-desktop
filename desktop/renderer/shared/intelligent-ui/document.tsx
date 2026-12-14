import { useId, type ReactNode } from 'react';
import { t } from '../locales/intelligent-ui';
import { evaluate, type UINode } from './runtime';
import { useDocumentState, type UIDocumentProps } from './use-document-state';
import { DataChart, DataTable, Diagram, displayValue } from './visuals';
import { Tabs, Breakdown } from './explorers';
import { ContentImage, Checklist } from './content';
import { LocalApp } from './app-host';

export function UIRuntime(props: UIDocumentProps) {
  const prefix = useId();
  const { doc, storageKey, onContinue, submitDisabled, onEvent, embedded } = props;
  const {
    values,
    update,
    step,
    action,
    actionStatus,
    toast,
    fallbackContinue,
    continueWithSelections,
    updateAppSelection,
  } = useDocumentState(props);
  function node(n: UINode): ReactNode {
    if (!n.appearance && n.when === undefined) return renderNode(n);
    const tokens = Object.entries(n.appearance || {})
      .map(([key, value]) => `iui-design-${key}-${value}`)
      .join(' ');
    return (
      <div
        key={n.id}
        className={`iui-composition ${tokens}`}
        hidden={n.when !== undefined && evaluate(n.when, values) !== true}
      >
        {renderNode(n)}
      </div>
    );
  }
  function renderNode(n: UINode): ReactNode {
    const id = `${prefix}-${n.id}`,
      value = displayValue(evaluate(n.value, values)),
      bound = n.bind ? values[n.bind] : null;
    switch (n.type) {
      case 'hero':
        return (
          <header key={n.id} className="iui-hero">
            {n.meta && <small>{n.meta}</small>}
            <h3>{n.label || doc.title}</h3>
            {n.value !== undefined && <p>{value}</p>}
          </header>
        );
      case 'callout':
        return (
          <aside key={n.id} className="iui-callout">
            {n.label && <strong>{n.label}</strong>}
            <p>{value}</p>
          </aside>
        );
      case 'box':
      case 'split':
        return (
          <div key={n.id} className={`iui-${n.type}`}>
            {n.children?.map(node)}
          </div>
        );
      case 'badge':
        return (
          <span key={n.id} className="iui-badge">
            {value || n.label}
          </span>
        );
      case 'progress': {
        const amount = evaluate(n.value, values);
        const valid = typeof amount === 'number' && Number.isFinite(amount);
        return (
          <div key={n.id} className="iui-progress">
            <div>
              <label htmlFor={id}>{n.label || n.id}</label>
              <output>{valid ? displayValue(amount) : '—'}</output>
            </div>
            <progress
              id={id}
              max={n.max! - n.min!}
              value={valid ? Math.max(0, Math.min(n.max! - n.min!, amount - n.min!)) : undefined}
            />
          </div>
        );
      }
      case 'choice':
        return (
          <fieldset key={n.id} className="iui-choice">
            <legend>{n.label || n.id}</legend>
            {n.items!.map((item) => (
              <label key={item.id} className={bound === item.id ? 'selected' : ''}>
                <input
                  type="radio"
                  name={id}
                  value={item.id}
                  checked={bound === item.id}
                  onChange={() => update(n.bind!, item.id)}
                />
                <span>
                  <strong>{item.label}</strong>
                  {item.description && <small>{item.description}</small>}
                </span>
              </label>
            ))}
          </fieldset>
        );
      case 'tabs':
        return (
          <Tabs
            key={n.id}
            node={n}
            selected={String(bound)}
            onSelect={(v) => update(n.bind!, v)}
            render={node}
          />
        );
      case 'breakdown':
        return <Breakdown key={n.id} node={n} values={values} />;
      case 'grid':
      case 'gallery':
        return (
          <div
            key={n.id}
            className={`iui-${n.type} iui-layout-${n.variant || (n.type === 'gallery' ? 'collage' : 'two')}${n.type === 'grid' && n.children?.length && n.children.every((child) => child.type === 'metric') ? ' iui-summary-grid' : ''}`}
          >
            {n.children?.map(node)}
          </div>
        );
      case 'heading': {
        const Tag = `h${n.level || 3}` as 'h2' | 'h3' | 'h4';
        return (
          <Tag key={n.id} className="iui-heading">
            {n.label}
          </Tag>
        );
      }
      case 'divider':
        return <hr key={n.id} className="iui-divider" />;
      case 'facts':
        return (
          <section key={n.id} className="iui-facts">
            {n.label && <h4>{n.label}</h4>}
            <dl>
              {n.rows!.map((row, i) => (
                <div key={i}>
                  <dt>{displayValue(evaluate(row[0], values))}</dt>
                  <dd>{displayValue(evaluate(row[1], values))}</dd>
                </div>
              ))}
            </dl>
          </section>
        );
      case 'list':
        return (
          <ul key={n.id} className="iui-list">
            {n.items!.map((item) => (
              <li key={item.id}>
                <strong>{item.label}</strong>
                {item.description && <p>{item.description}</p>}
              </li>
            ))}
          </ul>
        );
      case 'media':
        return (
          <article key={n.id} className="iui-media">
            {n.src && <ContentImage src={n.src} label={n.label} />}
            <div>
              <h4>{n.label}</h4>
              {n.value !== undefined && <p>{value}</p>}
            </div>
          </article>
        );
      case 'stepper':
        return (
          <div key={n.id} className={`iui-stepper${n.range ? ' iui-stepper-range' : ''}`}>
            <span id={id}>{n.label || n.id}</span>
            <div role="group" aria-labelledby={id}>
              <button
                type="button"
                aria-label={t('decreaseValue', { value: n.label || n.id })}
                disabled={Number(bound) <= n.min!}
                onClick={() => step(n, -1)}
              >
                −
              </button>
              <output aria-live="polite">
                {n.value === undefined ? displayValue(bound) : value}
              </output>
              <button
                type="button"
                aria-label={t('increaseValue', { value: n.label || n.id })}
                disabled={Number(bound) >= n.max!}
                onClick={() => step(n, 1)}
              >
                +
              </button>
            </div>
            {n.range && (
              <input
                type="range"
                aria-labelledby={id}
                min={n.min}
                max={n.max}
                step={n.step ?? 1}
                value={Number(bound)}
                onChange={(e) => {
                  const number = e.target.valueAsNumber;
                  if (Number.isFinite(number))
                    update(n.bind!, Math.max(n.min!, Math.min(n.max!, number)));
                }}
              />
            )}
          </div>
        );
      case 'stack':
      case 'row':
        return (
          <div key={n.id} className={`iui-${n.type}`}>
            {n.children?.map(node)}
          </div>
        );
      case 'image':
        return (
          <ContentImage
            key={n.id}
            src={n.src!}
            label={n.label}
            caption={n.value === undefined ? undefined : value}
          />
        );
      case 'section':
      case 'card':
        return (
          <section key={n.id} className={`iui-${n.type}`}>
            {n.label && <h4>{n.label}</h4>}
            {n.value !== undefined && <p>{value}</p>}
            {n.children?.map(node)}
          </section>
        );
      case 'text':
        return (
          <p key={n.id} className="iui-text">
            {n.label && <strong>{n.label} </strong>}
            {value}
          </p>
        );
      case 'metric':
        return (
          <div key={n.id} className="iui-metric">
            <span>{n.label}</span>
            <output>
              {value}
              {n.unit && <small>{n.unit}</small>}
            </output>
            {n.description && <p>{n.description}</p>}
          </div>
        );
      case 'slider':
      case 'number':
        return (
          <div key={n.id} className={`iui-field${n.type === 'slider' ? ' iui-range-field' : ''}`}>
            <label htmlFor={id}>
              {n.label || n.id}
              {n.type === 'slider' && (
                <output>{n.value === undefined ? displayValue(bound) : value}</output>
              )}
            </label>
            <input
              id={id}
              type={n.type === 'slider' ? 'range' : 'number'}
              min={n.min}
              max={n.max}
              step={n.step ?? 1}
              value={Number(bound)}
              onChange={(e) => {
                const number = e.target.valueAsNumber;
                if (Number.isFinite(number))
                  update(n.bind!, Math.max(n.min!, Math.min(n.max!, number)));
              }}
            />
            {n.type === 'slider' && (
              <div className="iui-range-scale" aria-hidden="true">
                <span>{n.min}</span>
                <span>{Number(((n.min! + n.max!) / 2).toFixed(4))}</span>
                <span>{n.max}</span>
              </div>
            )}
          </div>
        );
      case 'input':
        return (
          <div key={n.id} className="iui-field">
            <label htmlFor={id}>{n.label || n.id}</label>
            <input
              id={id}
              type="text"
              maxLength={10000}
              value={String(bound)}
              onChange={(e) => update(n.bind!, e.target.value)}
            />
          </div>
        );
      case 'select':
        return (
          <div key={n.id} className="iui-field">
            <label htmlFor={id}>{n.label || n.id}</label>
            <select id={id} value={String(bound)} onChange={(e) => update(n.bind!, e.target.value)}>
              {n.options!.map((v, i) => (
                <option key={i} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        );
      case 'segmented':
        return (
          <div key={n.id} className="iui-field">
            <span>{n.label}</span>
            <div
              className={`iui-segments${n.variant === 'quiet' ? ' iui-segments-quiet' : ''}`}
              role="group"
              aria-label={n.label}
            >
              {n.options!.map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={v === bound}
                  onClick={() => update(n.bind!, v)}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
        );
      case 'toggle':
        return (
          <label key={n.id} className="iui-toggle">
            <input
              type="checkbox"
              checked={Boolean(bound)}
              onChange={(e) => update(n.bind!, e.target.checked)}
            />
            {n.label || n.id}
          </label>
        );
      case 'button':
        return (
          <button
            key={n.id}
            type="button"
            className={`iui-reset${n.variant ? ` iui-button-${n.variant}` : ''}`}
            disabled={
              (n.action === 'continue' && (!onContinue || submitDisabled)) ||
              (n.action === 'event' && !onEvent)
            }
            onClick={() => void action(n)}
          >
            {n.label || t('reset')}
          </button>
        );
      case 'table':
        return <DataTable key={n.id} node={n} values={values} />;
      case 'chart':
        return <DataChart key={n.id} node={n} values={values} />;
      case 'diagram':
        return (
          <Diagram
            key={n.id}
            node={n}
            selected={String(bound)}
            explode={Number(values[n.explodeBind!] || 0)}
            onExplode={(v) => n.explodeBind && update(n.explodeBind, v)}
            onSelect={(part) => update(n.bind!, part)}
          />
        );
      case 'timeline':
      case 'checklist':
        return <Checklist key={n.id} node={n} values={values} onChange={update} />;
      case 'app':
        return (
          <LocalApp
            key={n.id}
            code={n.code!}
            label={n.label}
            onRepair={onContinue}
            storageKey={storageKey ? `${storageKey}:${n.id}` : undefined}
            render={(next, event) => (
              <UIRuntime
                embedded
                doc={next}
                onContinue={onContinue}
                onSnapshot={(text, selection) =>
                  updateAppSelection(n.id, next.title, text, selection)
                }
                submitDisabled={submitDisabled}
                onEvent={event}
              />
            )}
          />
        );
    }
  }
  return (
    <div className="iui-body">
      {toast}
      {!embedded && doc.body[0]?.type !== 'hero' && <h3>{doc.title}</h3>}
      {doc.body.map(node)}
      {fallbackContinue && (
        <div className="iui-continue">
          <button
            type="button"
            className="iui-reset iui-button-primary"
            disabled={submitDisabled}
            onClick={continueWithSelections}
          >
            {t('continueWithCurrentSelection')}
          </button>
        </div>
      )}
      {actionStatus && (
        <p className="iui-action-status" role="status">
          {actionStatus}
        </p>
      )}
    </div>
  );
}
