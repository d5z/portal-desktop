import { setTimeout as delay } from 'node:timers/promises';
import { ComputerError, type ComputerResult, type ComputerSnapshot } from './driver';
import { pidSelectorPrefix, type ComputerStep } from './operations';

type Control = ComputerSnapshot['elements'][number];

export function sameWindow(a: ComputerSnapshot, b: ComputerSnapshot) {
  return a.app.pid === b.app.pid && a.window.id === b.window.id;
}

export function selector(snapshot: ComputerSnapshot) {
  return { app: pidSelectorPrefix + snapshot.app.pid, window_id: snapshot.window.id };
}

// Validate every repeated selector before the first action, even when the
// observation comes after it. A window index is relative to a fresh listing
// and cannot attest to the identity of an already issued snapshot.
export function inheritBatchWindow(steps: ComputerStep[], snapshot?: ComputerSnapshot) {
  if (!snapshot && steps.every(({ operation }) => operation === 'computer.observe')) return;
  const bound: Record<string, unknown> = snapshot ? selector(snapshot) : steps[0].input;
  for (const [i, step] of steps.entries()) {
    if (step.operation !== 'computer.observe' || (!snapshot && i === 0)) continue;
    const { app, window_id, window_index, ...filters } = step.input;
    if (
      (app !== undefined &&
        app !== bound.app &&
        app !== snapshot?.app.name &&
        app !== snapshot?.app.bundle_id) ||
      (window_id !== undefined && window_id !== bound.window_id) ||
      (window_index !== undefined && window_index !== bound.window_index)
    )
      throw new Error(
        JSON.stringify({
          error: 'invalid_parameter',
          step: i + 1,
          message:
            'Window selector conflicts with the bound target. Omit app, window_id and window_index to inherit it. No steps ran.',
          retryable: false,
        }),
      );
    step.input = filters;
  }
}

function unique(snapshot: ComputerSnapshot, name: string) {
  if (snapshot.scanTruncated || snapshot.nextOffset || snapshot.offset || snapshot.truncated)
    return;
  const found = snapshot.elements.filter((item) => item.name === name);
  return found.length === 1 ? found[0] : undefined;
}

// Only explicit intermediate reads need content. Bound their combined cost so
// the final full snapshot and its pagination cursor still fit the tool budget.
function summarize(snapshot: ComputerSnapshot) {
  const matches = [];
  let remaining = 7000;
  for (const { index, role, name, value, url, linkText, enabled, focused } of snapshot.elements) {
    const row = { index, role, name, value, url, linkText, enabled, focused };
    remaining -= Buffer.byteLength(JSON.stringify(JSON.stringify(row)));
    if (remaining < 0) break;
    matches.push(row);
  }
  return {
    pid: snapshot.app.pid,
    window_id: snapshot.window.id,
    matches,
    nextOffset:
      matches.length < snapshot.elements.length
        ? (snapshot.offset ?? 0) + matches.length
        : snapshot.nextOffset,
    scanTruncated: snapshot.scanTruncated,
  };
}

export async function computerBatch(
  steps: ComputerStep[],
  initial: ComputerSnapshot | undefined,
  screenshot: boolean,
  signal: AbortSignal,
  dispatch: (operation: string, input: Record<string, unknown>) => Promise<ComputerResult>,
  publish: (snapshot: ComputerSnapshot) => void,
) {
  const receipts: Record<string, unknown>[] = [];
  let current = initial;
  let readIndexes: number[] = [];
  let uncertain = false;
  let confirmedFocus: number | undefined;
  let result: ComputerResult = {};
  for (const [i, step] of steps.entries()) {
    const started = Date.now();
    const { operation } = step;
    const observe = operation === 'computer.observe';
    const last = i === steps.length - 1;
    const { match, ...args } = step.input;
    args.screenshot = last && screenshot;
    const prior = current;
    const previous = steps[i - 1];
    // The native driver can filter one tree repeatedly. A final image
    // requires a fresh tree and revalidation of the read-only matches.
    const continueQuery =
      process.platform === 'darwin' &&
      observe &&
      prior &&
      args.query &&
      !args.foreground &&
      previous?.operation === 'computer.observe' &&
      previous.input.query &&
      previous.input.query !== args.query &&
      (!args.app ||
        (args.app === previous.input.app &&
          args.window_id === previous.input.window_id &&
          args.window_index === previous.input.window_index));
    const pinned = !observe || !args.app || continueQuery;
    let recovered: string | undefined;
    const fail = (code: string, message: string) => new ComputerError(code, message, operation);
    const read = async (input: Record<string, unknown>) => {
      const fresh = await dispatch('computer.observe', input);
      if (!fresh.snapshot || (pinned && prior && !sameWindow(prior, fresh.snapshot)))
        throw fail('window_changed', 'The selected window changed.');
      return fresh;
    };
    try {
      if (observe) {
        if (prior && pinned) Object.assign(args, selector(prior));
        if (prior && continueQuery) {
          delete args.window_index;
          args.filter_snapshot_id = prior.id;
          // Only the summary rows actually returned to this caller qualify
          // for a subsequent subtree read. Native rechecks their AX identity.
          args.batch_read_indexes = readIndexes;
        }
        try {
          result = await read(args);
        } catch (error) {
          if (!(error instanceof ComputerError) || error.code !== 'window_not_found') throw error;
          // Keep all window selectors. Retry only this read, never a completed step.
          await delay(200, undefined, { signal });
          result = await read(args.foreground ? { ...args, foreground: false } : args);
          recovered = error.code;
        }
      } else {
        if (!prior) throw fail('stale_snapshot', 'Start with an observation.');
        if (uncertain) throw fail('action_unconfirmed', 'An earlier action could not be verified.');
        // A focus result can page the editor out of the first 200 controls.
        // Only the immediately preceding verified focus can stand in for its
        // redundant index. Native if_empty rechecks that exact AX object.
        if (operation === 'computer.type' && args.if_empty && confirmedFocus !== undefined) {
          if (
            prior.focusedElementId !== confirmedFocus ||
            (args.element !== undefined && args.element !== confirmedFocus)
          )
            throw fail('focus_changed', 'The focused control changed. No input was sent.');
          delete args.element;
        }
        let control: Control | undefined;
        if (typeof match === 'string') {
          const observed = unique(prior, match);
          if (observed) control = observed;
          else {
            const fresh = await read({ ...selector(prior), query: match, screenshot: false });
            current = fresh.snapshot!;
            control = unique(current, match);
            recovered = 'control_lookup';
          }
          if (!control)
            throw fail('ambiguous_target', 'No unique matching control. Inspect the window.');
          args.element = control.index;
        } else if (args.element !== undefined) {
          control = prior.elements.find((row) => row.index === args.element);
          if (!control) throw fail('stale_snapshot', 'Control is absent from the latest page.');
        }
        if (control?.enabled === false)
          throw fail('element_disabled', 'The selected control is disabled.');
        args.snapshot_id = current!.id;
        try {
          result = await dispatch(operation, args);
        } catch (error) {
          // macOS rejects these stale references *before* dispatch. Rebind
          // only an explicit, unambiguous name, never coordinates or text.
          if (
            !(error instanceof ComputerError) ||
            process.platform !== 'darwin' ||
            !['snapshot_stale', 'element_not_found'].includes(error.code) ||
            typeof match !== 'string' ||
            !control ||
            recovered
          )
            throw error;
          const fresh = await read({ ...selector(prior), query: match, screenshot: false });
          const found = unique(fresh.snapshot!, match);
          if (
            !found ||
            found.enabled === false ||
            found.role !== control.role ||
            found.value !== control.value
          )
            throw fail('target_changed', 'Control changed during recovery.');
          result = await dispatch(operation, {
            ...args,
            element: found.index,
            snapshot_id: fresh.snapshot!.id,
          });
          args.element = found.index;
          recovered = error.code;
        }
        if (!result.snapshot || !sameWindow(prior, result.snapshot))
          throw fail('window_changed', 'Check whether the action was delivered.');
        uncertain = !result.action?.verified && result.action?.verification?.state !== 'verified';
        confirmedFocus =
          !uncertain && operation === 'computer.focus' && typeof args.element === 'number'
            ? args.element
            : undefined;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ComputerError)
        throw new ComputerError(error.code, error.detail, operation, {
          failedStep: i + 1,
          steps: receipts,
        });
      throw error;
    }
    current = result.snapshot!;
    if (observe) confirmedFocus = undefined;
    publish(current);
    const skipped = result.action?.skipped;
    const summary = observe && !last ? summarize(current) : undefined;
    if (summary) {
      const retained = continueQuery ? new Set(current.subtreeRoots) : new Set<number>();
      readIndexes = [
        ...readIndexes.filter((index) => retained.has(index)),
        ...summary.matches.map(({ index }) => index),
      ];
    }
    receipts.push({
      operation,
      elapsedMs: Date.now() - started,
      reusedSnapshot: continueQuery && prior?.id === current.id ? true : undefined,
      recovered,
      skipped,
      ...summary,
      ...(result.action && {
        verified: result.action.verified,
        draftStatus: result.action.draftStatus,
        reason: result.action.verification?.reason,
      }),
    });
    if (skipped || (uncertain && !last && steps[i + 1].operation !== 'computer.observe')) break;
  }
  return {
    ...result,
    steps: receipts,
    completed: receipts.length === steps.length && !uncertain && !result.action?.skipped,
  };
}
