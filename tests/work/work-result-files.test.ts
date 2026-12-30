import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocalFilePreviews } from '../../desktop/main/app/local-file-preview';
import {
  LocalFileAction,
  LocalFileDirectory,
} from '../../desktop/renderer/shared/components/local-file-link';
import { expect, it } from 'vitest';
import {
  WorkResultBody,
  workResultLinks,
  workResultRows,
} from '../../desktop/renderer/work/components/results';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import type { WorkResult, WorkDeliveryFile } from '../../desktop/shared/work/domain';

const result: WorkResult = {
  id: 'sub_report:turn',
  taskId: 'sub_report',
  status: 'done',
  at: 1,
  executor: 'internal',
  sceneId: 'main',
  title: 'Report',
  workdir: '/project',
  summary: '[report](./two/report.md) [reference](input.csv)',
};
const file: WorkDeliveryFile = {
  source: '/project/two/report.md',
  path: '/saved/report.md',
  name: 'report.md',
  sha256: 'a'.repeat(64),
  bytes: 42,
};

function rows(entry?: WorkResult, recent?: WorkDeliveryFile) {
  const work = new WorkModel();
  work.snapshot = {
    endpoint: 'being',
    items: [],
    tasks: [],
    results: { next: '', unread: 0, entries: entry ? [entry] : [] },
    recentArtifacts: recent
      ? [
          {
            resultId: result.id,
            taskId: result.taskId,
            title: result.title,
            at: result.at,
            file: recent,
          },
        ]
      : [],
  };
  return workResultRows(work).rows;
}

it('keeps manifest order and distinct sources even when the archived bytes share a path', () => {
  const other = { ...file, source: '/project/one/report.md' };
  const stale = { ...file, source: '/project/input.csv', name: 'input.csv' };
  const base = 'beings://desktop/api/work/results/sub_report%3Aturn/files/';
  const [row] = rows({ ...result, files: [other, file] }, stale);
  expect(row.files).toEqual([
    { ...other, snapshotUrl: base + '0' },
    { ...file, snapshotUrl: base + '1' },
  ]);
});

it.each(['/project', 'C:/project'])('keeps case-distinct delivery paths separate in %s', (root) => {
  const files = ['report.md', 'REPORT.md'].map((name) => ({ ...file, source: root + '/' + name }));
  const links = workResultLinks(rows({ ...result, workdir: root, files })[0])!;
  for (const [index, { source }] of files.entries()) {
    const url = 'beings://desktop/api/work/results/sub_report%3Aturn/files/' + index;
    expect(links.fileForLink(source)?.snapshotUrl).toBe(url);
    expect(links.snapshotForSource(source)).toBe(url);
  }
  expect(links.fileForLink(root + '/Report.md')).toBeUndefined();
  expect(links.snapshotForSource(root + '/Report.md')).toBeUndefined();
});

it('binds a live alias to the source actually previewed and drops it after redirection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-source-'));
  try {
    const project = await realpath(root);
    const previews = new LocalFilePreviews(() => project);
    for (const directory of ['out', 'ref']) {
      await mkdir(path.join(project, directory));
      await writeFile(path.join(project, directory, 'report.md'), 'identical');
    }
    const source = path.join(project, 'out', 'report.md');
    const links = workResultLinks(rows({ ...result, files: [{ ...file, source }] })[0])!;
    const link = path.join(project, 'current');
    for (const directory of ['out', 'ref']) {
      await symlink(
        path.join(project, directory),
        link,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const preview = await previews.preview('current/report.md', true);
      expect(preview.path).toBe(path.join(project, directory, 'report.md'));
      expect(links.snapshotForSource(preview.path)).toBe(
        directory === 'out'
          ? 'beings://desktop/api/work/results/sub_report%3Aturn/files/0'
          : undefined,
      );
      await rm(link);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('does not promote references in empty or text-only deliveries', () => {
  expect(rows({ ...result, files: [] })[0].files).toEqual([]);
  expect(rows({ ...result, deliveryVersion: 1 })[0].files).toEqual([]);
});

it('preserves a recent index before the result page and a summary-only legacy link', () => {
  const recent = {
    ...file,
    snapshotUrl: 'beings://desktop/api/work/results/sub_report%3Aturn/files/2',
  };
  expect(rows(undefined, recent)[0].files).toEqual([recent]);
  expect(rows(result, recent)[0].files).toEqual([recent]);
  expect(rows({ ...result, summary: '[report](report.md)' })[0].files).toEqual([
    { path: '/project/report.md', name: 'report.md' },
  ]);
});

it.each([
  ['/project', '/old', '/old/two/./report.md', '/project/two/report.md'],
  ['C:/New', 'C:/Old', 'c:/old/two/report.md', 'C:\\New\\two\\report.md'],
  ['/project', '/old', 'one/../two/report%2520x.md', '/project/two/report%20x.md'],
])(
  'resolves a delivered link %s from its current or previous root',
  (workdir, archivedWorkdir, link, source) => {
    const [delivery] = rows({ ...result, workdir, archivedWorkdir, files: [{ ...file, source }] });
    const render = (historical: boolean) =>
      renderToStaticMarkup(
        createElement(
          LocalFileAction.Provider,
          { value: () => {} },
          createElement(
            LocalFileDirectory.Provider,
            { value: workdir },
            createElement(WorkResultBody, {
              delivery: { ...delivery, historical },
              content: '[open](' + link + ')',
              className: 'summary',
              onPlace: () => {},
            }),
          ),
        ),
      );
    expect(render(false)).toContain(source);
    expect(render(true)).not.toContain('file-card');
  },
);

it('requires the accepted version and exact file index when a legacy manifest lacks a hash', () => {
  const work = new WorkModel();
  const run = { ...result, resultId: result.id, deliveryVersion: 2 };
  const oldFile = { ...file, sha256: '' };
  const url = 'beings://desktop/api/work/results/sub_report%3Aturn/files/';
  work.snapshot = {
    endpoint: 'being',
    tasks: [],
    results: {
      next: '',
      unread: 0,
      entries: [{ ...result, files: [{ ...file, source: '/project/one/report.md' }, oldFile] }],
    },
    items: [
      {
        id: 'work_report',
        title: 'Report',
        projectId: '',
        executor: 'internal',
        stage: 'done',
        priority: 'none',
        description: '',
        labels: [],
        dueDate: '',
        parentId: '',
        createdAt: 1,
        updatedAt: 3,
        runIds: [run.taskId],
        artifacts: [],
        notes: [],
        executions: [run],
        acceptedDeliveryVersion: 2,
      },
    ],
  };
  expect(work.results.isLegacyAcceptedFile(url + '0')).toBe(false);
  expect(work.results.isLegacyAcceptedFile(url + '1')).toBe(true);
  expect(work.results.isLegacyAcceptedFile(url + '2')).toBe(false);
  work.snapshot.items![0].stage = 'review';
  expect(work.results.isLegacyAcceptedFile(url + '1')).toBe(false);
});
