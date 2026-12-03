import { AnimatePresence } from 'motion/react';
import { DropdownMenuMotion } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { RichComposer, type RichComposerProps } from '../../shared/components/rich-composer';
import { useModel } from '../../shared/hooks/use-model';
import { ComposerMenuIcon } from '../../shared/icons/composer-menu';
import { ComposerExamples } from './composer-examples';
import { composerEditorExtensions } from './composer-command-extension';
import type { ChatState } from '../models/chat';
import { canUseComposerCommand, composerCommandQuery, insertComposerCommand, matchingComposerCommands, type ComposerCommandId } from '../models/composer-commands';
import type { WorkReferenceSummary } from '../../../shared/work-conversation';
import { workDraftLink } from '../../shared/lib/navigation';

/** Keep keystrokes out of the history render path; send always reads the live draft. */
export function ChatComposer({ state, onKeyDown, onExamples, queueEdit, loadWorkReferences, openWork, ...props }: Omit<RichComposerProps, 'value' | 'onChange'> & {
  state: ChatState; onExamples?: () => void; queueEdit?: { text: string; onChange: (text: string) => void };
  openWork?: (id: string) => void;
  loadWorkReferences?: () => Promise<WorkReferenceSummary[]>;
}) {
  useModel(state);
  const [, redraw] = useReducer((version: number) => version + 1, 0);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = root.current;
    if (!element || !openWork) return;
    const open = (event: Event) => openWork((event as CustomEvent<string>).detail);
    element.addEventListener('composer-open-work', open);
    return () => element.removeEventListener('composer-open-work', open);
  }, [openWork]);
  const menu = useRef<HTMLDivElement>(null);
  const focusAfterSelection = useRef(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [composing, setComposing] = useState(false);
  const [references, setReferences] = useState<WorkReferenceSummary[]>([]);
  const compositionEndedAt = useRef(0);
  const query = queueEdit ? null : composerCommandQuery(state.draft);
  const mentionQuery = loadWorkReferences && !queueEdit ? /(?:^|[\s（，。！？：、])@([^@\n[\]()]{0,80})$/u.exec(state.draft)?.[1] : undefined;
  const hasFocus = focused || !!root.current?.contains(document.activeElement);
  const mentioning = hasFocus && !composing && mentionQuery !== undefined && dismissed !== state.draft;
  useEffect(() => {
    if (!mentioning || !loadWorkReferences) return;
    let active = true;
    void loadWorkReferences().then(rows => { if (active) setReferences(rows); });
    return () => { active = false; };
  }, [mentioning, loadWorkReferences]);
  const queryText = mentionQuery?.replace(/\\([\\`*_{}[\]()#+.!<>~|-])/g, '$1').trim().toLowerCase() || '';
  const mentions = mentioning ? references.filter(row => row.title.toLowerCase().includes(queryText)).slice(0, 8) : [];
  const commands = query === null ? [] : matchingComposerCommands(query);
  const actions = commands.flatMap(command => command.id === 'ui' && onExamples ? [command.id, 'example' as const] : [command.id]);
  const optionCount = mentioning ? mentions.length : actions.length;
  const open = hasFocus && !composing && dismissed !== state.draft && optionCount > 0;
  const active = Math.min(selected, optionCount - 1);
  const select = (command: ComposerCommandId | 'example') => {
    if (command === 'example') { setDismissed(state.draft); onExamples?.(); return; }
    if (!canUseComposerCommand(command, state)) { setDismissed(state.draft); return; }
    focusAfterSelection.current = true;
    state.draft = insertComposerCommand(state.draft, command);
    state.changed();
  };
  const selectMention = (index: number) => {
    const { id, title, kind } = mentions[index];
    focusAfterSelection.current = true;
    state.draft = state.draft.slice(0, state.draft.lastIndexOf('@')) + workDraftLink(title, id, { kind: kind === 'project' ? 'project' : 'read' }) + ' ';
    state.changed();
  };
  useLayoutEffect(() => {
    if (focusAfterSelection.current) props.textareaRef.current?.focus();
    focusAfterSelection.current = false;
  }, [state.draft]);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!open || !element) return;
    const viewport = window.visualViewport;
    const position = () => {
      // Mobile keyboards shrink the visual viewport without changing dvh.
      const anchor = element.offsetParent;
      const bottom = (anchor ? anchor.getBoundingClientRect().top + anchor.clientTop : 0) + element.offsetTop + element.offsetHeight;
      const visibleTop = viewport?.offsetTop || 0;
      const visibleHeight = viewport?.height || innerHeight;
      const visibleBottom = Math.min(bottom, visibleTop + visibleHeight - 8);
      element.style.translate = `0 ${visibleBottom - bottom}px`;
      element.style.setProperty('--composer-menu-height', `${Math.max(0, Math.min(visibleBottom - visibleTop - 8, visibleHeight / 2))}px`);
      const selected = element.querySelector<HTMLElement>('[aria-selected=true]');
      if (!selected) return;
      const bounds = element.getBoundingClientRect(), option = selected.getBoundingClientRect();
      // Scroll only the options, never the page or the focused editor.
      if (option.top < bounds.top) element.scrollTop += option.top - bounds.top;
      else if (option.bottom > bounds.bottom) element.scrollTop += option.bottom - bounds.bottom;
    };
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(position); };
    const observer = new ResizeObserver(schedule);
    for (const anchor of [element.offsetParent, root.current?.closest('#input-area'), root.current?.closest('.chat-root')]) {
      if (anchor) observer.observe(anchor);
    }
    position();
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
      cancelAnimationFrame(frame); observer.disconnect();
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
    };
  }, [open, active]);
  return <div ref={root} className="chat-composer" onFocus={() => setFocused(true)} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
  }}>
    <AnimatePresence>{open && <DropdownMenuMotion ref={menu} className="composer-slash-menu" role="listbox" aria-label={mentioning ? '引用工作' : '斜杠功能'} id={id}>
      {mentioning ? mentions.map(({ id: recordId, title, kind, project }, index) =>
        <button key={recordId} className="composer-command-main" type="button" role="option" id={`${id}-${index}`} aria-selected={active === index}
          tabIndex={-1} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelected(index)} onClick={() => selectMention(index)}>
          <ComposerMenuIcon chat kind="work"/><span className="composer-menu-copy"><strong>{title}</strong>
            <small>{{ task: '任务', goal: '目标', project: '项目' }[kind]}{project && ' · ' + project}</small>
          </span>
        </button>) : commands.map(command => {
        const index = actions.indexOf(command.id);
        return <div key={command.id} className="composer-command-row" role="presentation"><button className="composer-command-main" type="button" role="option" id={`${id}-${index}`}
        aria-selected={active === index} title={command.description} tabIndex={-1} onMouseDown={event => event.preventDefault()}
        onMouseEnter={() => setSelected(index)} onClick={() => select(command.id)}>
        <ComposerMenuIcon chat kind={command.id}/>
        <span className="composer-menu-copy"><strong>{command.label}</strong></span>
      </button>{command.id === 'ui' && onExamples && <ComposerExamples onSelect={() => select('example')} option={{ id: `${id}-${index + 1}`, selected: active === index + 1, onHover: () => setSelected(index + 1) }}/>}</div>;
      })}
    </DropdownMenuMotion>}</AnimatePresence>
    <RichComposer {...props} editorExtensions={composerEditorExtensions} aria-controls={open ? id : undefined} aria-autocomplete="list" aria-activedescendant={open ? `${id}-${active}` : undefined}
      value={queueEdit?.text ?? state.draft} onCompositionStart={event => { setComposing(true); props.onCompositionStart?.(event); }}
      onCompositionEnd={event => { setComposing(false); compositionEndedAt.current = Date.now(); props.onCompositionEnd?.(event); }}
      onKeyDown={event => {
        if (composing || event.nativeEvent.isComposing || event.keyCode === 229 || (event.key === 'Enter' && Date.now() - compositionEndedAt.current < 50)) return;
        if (open && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
          if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation();
            if (event.key === 'Escape') setDismissed(state.draft);
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setSelected((active + (event.key === 'ArrowDown' ? 1 : -1) + optionCount) % optionCount);
            else if (mentioning) selectMention(active);
            else select(actions[active]);
            return;
          }
        }
        onKeyDown?.(event);
      }} onChange={value => {
        if (queueEdit) { queueEdit.onChange(value); return; }
        const hadText = Boolean(state.draft.trim());
        state.draft = value;
        setSelected(0); setDismissed(null);
        // The surrounding send/stop and queue controls only depend on emptiness.
        if (hadText !== Boolean(value.trim())) state.changed();
        else redraw();
      }} />
  </div>;
}
