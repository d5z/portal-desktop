import { readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

const layers = [
  'desktop/main',
  'desktop/preload',
  'desktop/renderer',
  'desktop/shared',
  'web',
  'plugins/sdk',
];
const modulePath = (file: string) =>
  path
    .relative('.', file)
    .split(path.sep)
    .join('/')
    .replace(/^desktop\//, '');
const webServer =
  /^web\/(?:(?:server|proxy)(?:\.mjs|\.d\.mts)?|(?:attachment-api|portal-server|computer-stream|computer-control)(?:\.ts)?)$/;
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const file = path.join(directory, entry.name);
    return entry.isDirectory()
      ? sources(file)
      : /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)
        ? [file]
        : [];
  });
}

function typeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (clause?.isTypeOnly) return true;
  if (ts.isImportDeclaration(node) && node.importClause?.name) return false;
  const bindings = ts.isImportDeclaration(node)
    ? node.importClause?.namedBindings
    : node.exportClause;
  return (
    !!bindings &&
    (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((item) => item.isTypeOnly)
  );
}

const runtimeInTypes: string[] = [];
const workRequestDispatches: string[] = [];
const desktopRequests = {
  declared: new Set<string>(),
  registered: new Set<string>(),
  invoked: new Set<string>(),
};
const graph = new Map<string, string[]>();
const edges = layers.flatMap((directory) => {
  const layer = modulePath(directory);
  return sources(path.resolve(directory)).flatMap((file) => {
    const imports: { specifier: string; typeOnly: boolean; lazy?: boolean }[] = [];
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    if (path.basename(file) === 'types.ts') {
      for (const statement of source.statements) {
        if (
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          (ts.isModuleDeclaration(statement) &&
            statement.flags & ts.NodeFlags.GlobalAugmentation) ||
          ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
            typeOnly(statement))
        )
          continue;
        runtimeInTypes.push(modulePath(file) + ': ' + statement.getText(source).slice(0, 80));
      }
    }
    const from = modulePath(file);
    const workDomain = /^main\/work\/(queries|runs)\//.test(from);
    function visit(node: ts.Node) {
      if (
        from === 'shared/host/ipc.ts' &&
        ts.isInterfaceDeclaration(node) &&
        node.name.text === 'DesktopRequests'
      ) {
        for (const member of node.members) {
          if (member.name && ts.isStringLiteral(member.name))
            desktopRequests.declared.add(member.name.text);
        }
      }
      if (
        (layer === 'main' || layer === 'preload') &&
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression)
      ) {
        const channel = node.arguments[0];
        if (channel && ts.isStringLiteral(channel) && channel.text.startsWith('beings:')) {
          if (layer === 'main' && node.expression.text === 'handle')
            desktopRequests.registered.add(channel.text);
          if (layer === 'preload' && node.expression.text === 'invoke')
            desktopRequests.invoked.add(channel.text);
        }
      }
      if (
        workDomain &&
        ts.isPropertyAccessExpression(node) &&
        node.name.text === 'handle' &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'host'
      ) {
        workRequestDispatches.push(from + ': ' + node.getText(source));
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        imports.push({ specifier: node.moduleSpecifier.text, typeOnly: typeOnly(node) });
      }
      if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteral(node.moduleReference.expression)
      ) {
        imports.push({
          specifier: node.moduleReference.expression.text,
          typeOnly: node.isTypeOnly,
        });
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      )
        imports.push({
          specifier: node.arguments[0].text,
          typeOnly: false,
          lazy: node.expression.kind === ts.SyntaxKind.ImportKeyword,
        });
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        imports.push({ specifier: node.argument.literal.text, typeOnly: true });
      ts.forEachChild(node, visit);
    }
    visit(source);
    const dependencies: string[] = [];
    graph.set(from, dependencies);
    return imports.map(({ specifier, typeOnly, lazy }) => {
      const local = specifier.startsWith('.');
      const target = local
        ? modulePath(path.resolve(path.dirname(file), specifier)).replace(/\.(?:jsx?|tsx?)$/, '')
        : specifier;
      if (local && !typeOnly && !lazy) {
        const resolved = ts.resolveModuleName(
          specifier,
          file,
          {
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            allowJs: true,
          },
          ts.sys,
        ).resolvedModule;
        // A sibling declaration can describe a JS implementation, as in web/proxy.mjs.
        if (resolved)
          dependencies.push(
            resolved.resolvedFileName.endsWith('.d.mts')
              ? target
              : modulePath(resolved.resolvedFileName),
          );
      }
      return { typeOnly, layer, source: from, specifier, target };
    });
  });
});

const nodeImport = (specifier: string) =>
  specifier.startsWith('node:') || builtinModules.includes(specifier);

test('every desktop request has a typed main handler and a preload caller', () => {
  expect(desktopRequests.declared.size).toBeGreaterThan(0);
  expect(desktopRequests.registered).toEqual(desktopRequests.declared);
  expect(desktopRequests.invoked).toEqual(desktopRequests.declared);
});

test('types.ts contains only type declarations and type-only imports and exports', () => {
  expect(runtimeInTypes).toEqual([]);
});

test('shared feature protocols do not depend on the assembled desktop API or IPC map', () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === 'shared' &&
        edge.source !== 'shared/host/ipc.ts' &&
        (edge.target === 'shared/types' || edge.target === 'shared/host/ipc'),
    ),
  ).toEqual([]);
});

test('message catalogs only depend on the shared translator', () => {
  expect(
    edges.filter(
      (edge) => /\/locales(?:\/[^/]+)?\.ts$/.test(edge.source) && edge.target !== 'shared/i18n',
    ),
  ).toEqual([]);
});

test('local synchronous imports have no cycles', () => {
  const visited = new Set<string>();
  const stack: string[] = [];
  function visit(file: string) {
    if (visited.has(file)) return;
    const cycle = stack.indexOf(file);
    if (cycle >= 0) throw new Error([...stack.slice(cycle), file].join(' -> '));
    stack.push(file);
    for (const target of graph.get(file)!) {
      if (graph.has(target)) visit(target);
    }
    stack.pop();
    visited.add(file);
  }
  for (const file of graph.keys()) visit(file);
});

test('browser code cannot import main, preload, Web server or Node/Electron APIs', () => {
  expect(
    edges.filter(
      (edge) =>
        (edge.layer === 'renderer' || (edge.layer === 'web' && !webServer.test(edge.source))) &&
        (/^(?:main|preload)\//.test(edge.target) ||
          webServer.test(edge.target) ||
          /^electron(?:\/|$)/.test(edge.specifier) ||
          nodeImport(edge.specifier)),
    ),
  ).toEqual([]);
});

test('desktop and shared code cannot depend on the Web application', () => {
  expect(edges.filter((edge) => edge.layer !== 'web' && edge.target.startsWith('web/'))).toEqual(
    [],
  );
});

test('main and preload use shared contracts instead of importing another process', () => {
  expect(
    edges.filter(
      (edge) =>
        (edge.layer === 'main' && /^(?:preload|renderer)\//.test(edge.target)) ||
        (edge.layer === 'preload' && /^(?:main|renderer)\//.test(edge.target)),
    ),
  ).toEqual([]);
});

test('the types-only plugin SDK is independent of client source', () => {
  expect(
    edges.filter(
      (edge) =>
        (edge.layer === 'plugins/sdk' &&
          edge.specifier.startsWith('.') &&
          !edge.target.startsWith('plugins/sdk/')) ||
        (!edge.typeOnly && /^plugins\/sdk(?:\/|$)/.test(edge.target)),
    ),
  ).toEqual([]);
});

test('shared contracts and renderer utilities do not depend on feature implementations', () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === 'shared' &&
        (/^(?:main|preload|renderer)\//.test(edge.target) ||
          /^electron(?:\/|$)/.test(edge.specifier) ||
          nodeImport(edge.specifier)),
    ),
  ).toEqual([]);
  expect(
    edges.filter(
      (edge) =>
        edge.source.startsWith('renderer/shared/') &&
        edge.target.startsWith('renderer/') &&
        !edge.target.startsWith('renderer/shared/'),
    ),
  ).toEqual([]);
});

test('feature models, services, runtimes and history remain independent of React, components, hooks and styles', () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === 'renderer' &&
        /\/(?:models|services|runtime|history)\//.test(edge.source) &&
        (/\/(?:components|hooks)\//.test(edge.target) ||
          /\.s?css$/.test(edge.target) ||
          /^react(?:-dom)?(?:\/|$)/.test(edge.specifier)),
    ),
  ).toEqual([]);
});

test('main features cannot import the process entry or composition root', () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === 'main' &&
        (edge.target === 'main/main' ||
          (edge.target === 'main/app/bootstrap' && edge.source !== 'main/main.ts')),
    ),
  ).toEqual([]);
});

test('renderer pure utilities and icon assets do not import UI or feature state', () => {
  expect(
    edges.filter(
      (edge) =>
        /renderer\/shared\/(?:lib|icons)\//.test(edge.source) &&
        (/\/(?:components|hooks|models|services)\//.test(edge.target) ||
          /\.(?:s?css)$/.test(edge.specifier)),
    ),
  ).toEqual([]);
});

test('renderer features do not load the shell', () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === 'renderer' &&
        !edge.typeOnly &&
        edge.target.startsWith('renderer/app/') &&
        !edge.source.startsWith('renderer/app/') &&
        edge.source !== 'renderer/main.tsx',
    ),
  ).toEqual([]);
});

test('Work, Preview and Subagent share UI without importing private feature implementations', () => {
  expect(
    edges.filter(
      (edge) =>
        /^renderer\/(?:work|preview|subagent)\//.test(edge.source) &&
        /^renderer\/(?:home|chat)\//.test(edge.target),
    ),
  ).toEqual([]);
});

test('feature CSS modules stay private to their owner', () => {
  expect(
    edges.filter((edge) => {
      if (!edge.target.endsWith('.module.scss') || !edge.target.startsWith('renderer/'))
        return false;
      const owner = edge.target.split('/')[1];
      return owner !== 'shared' && !edge.source.startsWith('renderer/' + owner + '/');
    }),
  ).toEqual([]);
});

test('platform and agent adapters stay independent of orchestration', () => {
  expect(
    edges.filter(
      (edge) =>
        (edge.source.startsWith('main/platform/') && /^main\/(?!platform\/)/.test(edge.target)) ||
        (edge.source.startsWith('main/agent-bridge/') &&
          /^main\/(?:work|portal|app)\//.test(edge.target)) ||
        (edge.source.startsWith('main/subagent/') &&
          /^main\/portal\/(?:supervisor|controller)/.test(edge.target)),
    ),
  ).toEqual([]);
});

test('Portal transport and capability runtime do not load business modules', () => {
  expect(
    edges.filter(
      (edge) =>
        (edge.source === 'main/portal/client-server.ts' || edge.source.startsWith('main/capabilities/')) &&
        !edge.typeOnly &&
        /^main\/(?!capabilities\/|locales\/)/.test(edge.target),
    ),
  ).toEqual([]);
});

test('Work storage, execution rules and plugin views stay independent of transport', () => {
  expect(
    edges.filter(
      (edge) =>
        /^(?:main\/work\/(?:items|projects|execution|plugin-views)|shared\/work\/(?:domain|types|view))\.ts$/.test(
          edge.source,
        ) && /^(?:main\/work\/network|shared\/work\/transport)(?:\.ts)?$/.test(edge.target),
    ),
  ).toEqual([]);
});

test('Work queries and execution never load or call request handlers', () => {
  expect(workRequestDispatches).toEqual([]);
  expect(
    edges.filter(
      (edge) =>
        !edge.typeOnly &&
        /^main\/work\/(queries|runs)\//.test(edge.source) &&
        (/^main\/work\/(routes\/|network$|context$)/.test(edge.target) ||
          (edge.source.startsWith('main/work/queries/') &&
            edge.target.startsWith('main/work/runs/'))),
    ),
  ).toEqual([]);
});

test('feature modules do not load their owning controllers', () => {
  const boundaries = [
    [
      /^main\/portal\/(command|runner|service-record|service-history|service-status|windows-service)\.ts$/,
      'main/portal/background',
    ],
    [/^renderer\/chat\/(history|runtime)\//, 'renderer/chat/runtime/stream'],
    [/^renderer\/work\/(models|services|runtime)\//, 'renderer/work/models/work'],
    [/^renderer\/plugins\/dsh\//, 'renderer/plugins/dsh/page'],
    [/^renderer\/shared\/components\/markdown\//, 'renderer/shared/components/markdown'],
    [/^renderer\/town\/models\//, 'renderer/town/models/town'],
    [/^renderer\/app\/models\//, 'renderer/app/models/app'],
  ] as const;
  expect(
    edges.filter(
      (edge) =>
        !edge.typeOnly &&
        boundaries.some(([source, target]) => source.test(edge.source) && edge.target === target),
    ),
  ).toEqual([]);
});
