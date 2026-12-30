import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const directory = new URL('../../.github/workflows/', import.meta.url);
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, parse(readFileSync(new URL(name, directory), 'utf8'))]),
);

it.each(Object.keys(workflows))('%s has no automatic GitHub triggers', (name) => {
  const { on } = workflows[name];
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) expect(['workflow_dispatch', 'workflow_call']).toContain(event);
});

it('keeps manual tests and requires a historical run for GitHub release retries', () => {
  expect(workflows['desktop-tests.yml'].on).toHaveProperty('workflow_dispatch');
  expect(workflows['checks.yml'].on).toHaveProperty('workflow_call');
  const release = workflows['release.yml'];
  expect(release.on.workflow_dispatch.inputs.source_run).toMatchObject({
    required: true,
    type: 'string',
  });
  expect(release.jobs.publish.if).toBe(
    "needs.preflight.outputs.publish == 'true' && needs.preflight.outputs.tag == 'v0.1.22'",
  );
});

it('builds the macOS background smoke test with the preview-only Town and model controls', () => {
  const steps = workflows['desktop-tests.yml'].jobs['native-background'].steps;
  const build = steps.find((step: { run?: string }) => step.run?.includes('pnpm run package'));
  expect(build.run).toContain('PORTAL_DESKTOP_RELEASE_TAG="v$version-rc.1" pnpm run package');
});
