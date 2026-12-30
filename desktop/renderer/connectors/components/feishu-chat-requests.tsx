import { FeishuPersonalSlot } from '../../shared/components/feishu-personal-slot';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  createContext,
  useContext,
  type ReactNode,
} from 'react';
import { connectorContextChanged, feishuConnectionChannel } from '../../../shared/home/connectors';
import { t } from '../../locales/home';
import { chatConnectorHome, type ConnectorClient } from '../services/chat-connectors';
import {
  checkPersonal,
  isWrite,
  currentBinding,
  processLocalCards,
  type ReviewCard,
  decidePersonal,
  opNames,
} from '../services/feishu-chat';
import { FeishuReview } from './feishu-review';
import buttons from './feishu.module.scss';
import styles from './feishu-personal.module.scss';

type Execution = {
  client: ConnectorClient;
  scene: string;
  reference: string;
  binding: string;
  controller: AbortController;
  label: string;
  result: Promise<string | undefined>;
};
type Inbox = {
  jobs: Execution[];
  submit(job: Execution): void;
  seen: Set<string>;
  clear(job: Execution): void;
};
const PersonalInbox = createContext<Inbox | null>(null);
const FeishuClient = createContext<ConnectorClient | undefined>(undefined);
export function FeishuChatHost({
  client,
  children,
}: {
  client?: ConnectorClient;
  children: ReactNode;
}) {
  // An accepted operation belongs to the authenticated host, not the active turn.
  // Results stay in memory for the originating scene, never in chat history.
  const [jobs, setJobs] = useState<Execution[]>([]);
  const [review, setReview] = useState<ReviewCard>();
  const dismissed = useRef(new Set<string>());
  const pending = useRef(new Set<Execution>());
  const [seen] = useState(() => new Set<string>());
  const submit = (job: Execution) => {
    pending.current.add(job);
    setJobs((items) => [...items, job]);
    void job.result.then((text) => {
      if (!text || job.controller.signal.aborted) clear(job);
      else if (pending.current.has(job)) {
        const timer = window.setTimeout(() => clear(job), 600000);
        job.controller.signal.addEventListener('abort', () => window.clearTimeout(timer), {
          once: true,
        });
      }
    });
  };
  const clear = (job: Execution) => {
    if (!pending.current.delete(job)) return;
    job.controller.abort();
    setJobs((items) => items.filter((item) => item !== job));
  };
  useEffect(() => {
    const entries = pending.current;
    const hidden = dismissed.current;
    const reset = () => {
      for (const job of entries) job.controller.abort();
      entries.clear();
      hidden.clear();
      setReview(undefined);
      setJobs([]);
    };
    window.addEventListener(connectorContextChanged, reset);
    return () => {
      window.removeEventListener(connectorContextChanged, reset);
      reset();
    };
  }, [client]);
  const poll = useEffectEvent(
    async (
      signal: AbortSignal,
      running: Set<string>,
      presence: { next: number; local: boolean; polling: boolean },
    ) => {
      if (!client || ('resources' in client && document.hidden)) return;
      const home = await chatConnectorHome(client, () => !signal.aborted);
      if (signal.aborted) return;
      if (!home) {
        presence.polling = false;
        return setReview(undefined);
      }
      await processLocalCards(home, signal, running, presence, {
        dismissed: dismissed.current,
        show: (card) => setReview((previous) => (previous?.id === card?.id ? previous : card)),
      });
    },
  );
  useEffect(() => {
    if (!client) return;
    const web = 'resources' in client;
    let timer: number;
    let controller = new AbortController();
    let wake: () => void;
    function start() {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      const running = new Set<string>();
      const presence = { next: 0, local: false, polling: false };
      let busy = false;
      let refresh = false;
      wake = () => {
        if (web && document.hidden) return;
        clearTimeout(timer);
        presence.next = 0;
        if (busy) refresh = true;
        else void tick();
      };
      clearTimeout(timer);
      async function tick() {
        busy = true;
        try {
          await poll(signal, running, presence);
        } catch (error) {
          if (
            error instanceof Error &&
            'status' in error &&
            [401, 403, 404].includes(Number(error.status))
          )
            presence.polling = false;
        }
        busy = false;
        if (signal.aborted) return;
        if (refresh) {
          refresh = false;
          wake();
        } else if (presence.polling && !(web && document.hidden)) {
          timer = window.setTimeout(() => void tick(), 4500);
        }
      }
      void tick();
    }
    start();
    const channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(feishuConnectionChannel)
        : undefined;
    if (channel)
      channel.onmessage = ({ data }) => {
        if (data === 'connected') wake();
      };
    const resume = () => {
      if (!document.hidden) wake();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener(connectorContextChanged, start);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      channel?.close();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener(connectorContextChanged, start);
    };
  }, [client]);
  return (
    <FeishuClient.Provider value={client}>
      <PersonalInbox.Provider value={{ jobs, submit, clear, seen }}>
        <FeishuPersonalSlot.Provider value={client ? SceneCard : null}>
          {children}
          {review && !review.signal.aborted && (
            <FeishuReview
              key={review.id}
              card={review}
              close={() => {
                if (review.signal.aborted) return;
                dismissed.current.add(review.id);
                setReview((item) => (item?.id === review.id ? undefined : item));
              }}
            />
          )}
        </FeishuPersonalSlot.Provider>
      </PersonalInbox.Provider>
    </FeishuClient.Provider>
  );
}

function SceneCard({ scene, reference }: { scene: string; reference?: string }) {
  const { jobs } = useContext(PersonalInbox)!;
  const client = useContext(FeishuClient);
  const job = jobs.findLast(
    (entry) =>
      entry.client === client &&
      entry.scene === scene &&
      !entry.controller.signal.aborted &&
      (!reference || entry.reference === reference),
  );
  if (job) return <PersonalResult key={job.reference} job={job} />;
  if (!reference) return null;
  return <FeishuChatRequests key={scene + reference} scene={scene} reference={reference} />;
}

function PersonalResult({ job }: { job: Execution }) {
  const client = useContext(FeishuClient)!;
  const { clear } = useContext(PersonalInbox)!;
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    const current = () => !ctl.signal.aborted && !job.controller.signal.aborted;
    async function show() {
      const result = await job.result;
      if (!result || !current()) return;
      const home = await chatConnectorHome(client, current);
      if (!home) throw new Error();
      const binding = await currentBinding(home, ctl.signal);
      if (!current()) return;
      if (binding === job.binding) setText(job.label + '\n' + result);
      else setText(t('fcChanged'));
    }
    void show().catch(() => {
      if (current()) setFailed(true);
    });
    return () => ctl.abort();
  }, [client, job, attempt]);
  return (
    <aside className={styles.chatCard} role="status">
      <div className={styles.line}>
        <strong>
          {t('fcPersonal')} · {t(text || failed ? 'fcResult' : 'fcWaiting')}
        </strong>
        {failed && (
          <button
            className={buttons.link}
            onClick={() => {
              setFailed(false);
              setAttempt((v) => v + 1);
            }}
          >
            {t('fcCheckResult')}
          </button>
        )}
        {(text || failed) && (
          <button className={buttons.link} onClick={() => clear(job)}>
            {t('fcClear')}
          </button>
        )}
      </div>
      {failed && <div>{t('fcChecking')}</div>}
      {text && <div className={styles.answer}>{text}</div>}
    </aside>
  );
}

function FeishuChatRequests({ scene, reference }: { scene: string; reference: string }) {
  const client = useContext(FeishuClient)!;
  const { submit, seen } = useContext(PersonalInbox)!;
  const [message, setMessage] = useState<string>();
  const run = useEffectEvent(async (signal: AbortSignal) => {
    // Strict Mode discards its first effect immediately. Record every live
    // attempt before any I/O so changing accounts cannot revive a failed job.
    await Promise.resolve();
    if (signal.aborted || seen.has(reference)) return;
    seen.add(reference);
    if (seen.size > 256) seen.delete(seen.values().next().value!);
    const home = await chatConnectorHome(client, () => !signal.aborted);
    if (!home) throw new Error();
    const { card, status } = await checkPersonal(home, signal, reference);
    if (signal.aborted) return;
    if (!card || !card.req.arguments) {
      setMessage(status ?? t('fcCardExpired'));
      return;
    }
    if (card.route?.state !== 'connected' || !card.route.connection_id) {
      void decidePersonal(home, signal, card, false).catch(() => undefined);
      setMessage(t('fcNoRoute'));
      return;
    }
    const op = card.req.arguments;
    if (!card.route.enabled.includes(op.tool)) {
      void decidePersonal(home, signal, card, false).catch(() => undefined);
      setMessage(t('fcDisabled'));
      return;
    }
    const controller = new AbortController();
    const label = [
      t(card.local ? 'fcLocal' : 'fcCloud'),
      opNames[op.tool](),
      'title' in op ? op.title : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const result = decidePersonal(home, controller.signal, card, true).catch((error: unknown) => {
      if ((error as { code?: string })?.code === 'feishu_cli_busy') return t('fcBusy');
      return t(isWrite(op) ? 'fcUnknown' : 'fcFailed');
    });
    submit({ client, scene, reference, binding: card.owner.binding, controller, result, label });
  });
  useEffect(() => {
    const ctl = new AbortController();
    const reset = () => {
      ctl.abort();
      setMessage(undefined);
    };
    window.addEventListener(connectorContextChanged, reset);
    void run(ctl.signal).catch(() => {
      if (!ctl.signal.aborted) setMessage(t('fcFailed'));
    });
    return () => {
      reset();
      window.removeEventListener(connectorContextChanged, reset);
    };
  }, [reference, scene, client]);
  return message ? (
    <aside className={styles.chatCard} role="status">
      <div className={styles.line}>
        <span className={styles.notice}>{message}</span>
        <button type="button" className={buttons.link} onClick={() => setMessage(undefined)}>
          {t('fcClear')}
        </button>
      </div>
    </aside>
  ) : null;
}
