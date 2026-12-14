import { useState, useEffect } from 'react';
import type { DshClientRuntime } from './runtime';
import { t } from '../../locales/plugins';
import type { DshCommand } from '../../../shared/plugins/dsh';

export function DshCommands({ runtime }: { runtime: DshClientRuntime }) {
  const panels = runtime.slots.filter((slot) => slot.name === 'main' || slot.name === 'rightbar');
  const openPanel = async (action: () => void) => {
    if (runtime.closeSettings && !(await runtime.closeSettings())) return;
    runtime.closeManager();
    action();
  };
  return (
    <>
      <DshCommandPicker runtime={runtime} />
      {runtime.shortcutConflicts.map((message) => (
        <p key={message} role="status">
          {message}
        </p>
      ))}
      <h3>{t('actionPanels')}</h3>
      <div className="dsh-actions">
        {runtime.sidebarTabs.map((tab) => (
          <button
            className="secondary"
            key={tab.id}
            onClick={() => void openPanel(() => runtime.openSidebarTab(tab.kind))}
          >
            {tab.title()}
          </button>
        ))}
        {panels.map((slot, index) => (
          <button
            className="secondary"
            key={`${slot.owner}:${slot.name}:${slot.key ?? slot.id ?? index}`}
            onClick={() =>
              void openPanel(() => {
                if (slot.name === 'main') runtime.selectPanel(slot.key!);
                else runtime.openRightbar();
              })
            }
          >
            {slot.label || slot.key || slot.owner}
          </button>
        ))}
      </div>
      {!runtime.sidebarTabs.length && !panels.length && (
        <p className="field-help">{t('emptyPanels')}</p>
      )}
    </>
  );
}

function DshCommandPicker({ runtime }: { runtime: DshClientRuntime }) {
  const [commands, setCommands] = useState<DshCommand[]>([]);
  const [input, setInput] = useState(''),
    [result, setResult] = useState(''),
    [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let active = true;
    void runtime.commandUi?.candidates().then(
      (rows) => {
        if (active) setCommands(rows);
      },
      (error) => {
        if (active) setResult(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [runtime, runtime.lifecycleVersion]);
  const execute = async (text: string, option?: { id: string; label: string }) => {
    setBusy(true);
    setResult('');
    setChoices([]);
    try {
      const decoration = runtime.commandUi?.decorations.get(text.trim().slice(1));
      if (
        decoration?.ui.kind === 'popupSelect' &&
        (!decoration.available || decoration.available())
      ) {
        if (option) {
          await decoration.ui.onSelect(option, { sessionId: '' });
          setResult(t('selectionSubmitted', { label: option.label }));
        } else {
          const options = await decoration.ui.options();
          setChoices(options);
          if (!options.length) setResult(t('noOptionsAvailable'));
        }
      } else setResult((await runtime.executeCommand(text)).text || t('commandExecuted'));
    } catch (error) {
      setResult(String(error));
    } finally {
      setBusy(false);
    }
  };
  if (!commands.length) return <p role="status">{result || t('emptyCommands')}</p>;
  return (
    <section className="dsh-command-section">
      <h3>{t('pluginCommands')}</h3>
      <p>{t('commandHelp')}</p>
      <div className="dsh-actions">
        {commands.map((command) => (
          <button
            className="secondary"
            key={command.name}
            disabled={busy}
            title={command.description}
            onClick={() => {
              setInput('/' + command.name);
              setChoices([]);
              setResult('');
            }}
          >
            /{command.name}
          </button>
        ))}
      </div>
      <form
        className="dsh-install"
        onSubmit={(event) => {
          event.preventDefault();
          void execute(input);
        }}
      >
        <label htmlFor="dsh-command">{t('commandAndArguments')}</label>
        <div>
          <input
            id="dsh-command"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setChoices([]);
            }}
            placeholder={t('enterCommandArguments')}
          />
          <button className="primary" disabled={busy || !input.trim()}>
            {t('runCommand')}
          </button>
        </div>
      </form>
      {!!choices.length && (
        <div className="dsh-actions">
          {choices.map((option) => (
            <button
              className="secondary"
              key={option.id}
              disabled={busy}
              onClick={() => void execute(input, option)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {result && <p role="status">{result}</p>}
    </section>
  );
}
