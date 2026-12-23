import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { computerCapability } from '../../desktop/main/computer/operations';
import type { Capability } from '../../desktop/main/capabilities/runtime';

// The CLI implements wait by polling. The provider exposes permission status
// separately. Both map to existing Portal operations, with no external runtime.
const methods: Record<string, string> = {
  capabilities: 'status',
  permissions: 'permissions',
  permissionsStatus: 'status',
  listApps: 'apps',
  launchApp: 'launch',
  listWindows: 'windows',
  getAppState: 'observe',
  wait: 'wait',
  click: 'click',
  performSecondaryAction: 'action',
  scroll: 'scroll',
  drag: 'drag',
  typeText: 'type',
  pressKey: 'key',
  hotkey: 'hotkey',
  pasteText: 'paste',
  setValue: 'set-value',
};

function catalog(platform: string) {
  vi.stubGlobal('process', { ...process, platform });
  return computerCapability(async () => {
    throw new Error('Discovery must not invoke a driver');
  });
}

function help(capability: Capability, method = '') {
  const call = capability.prepare({
    operation: method ? 'computer.' + method + '.help' : 'computer',
  });
  if (!('help' in call)) throw new Error('Expected help');
  return JSON.parse(call.help).actions;
}

afterEach(() => vi.unstubAllGlobals());

it.each(['darwin', 'win32', 'linux'])(
  'registers the %s catalog for both callers and validates every example',
  (platform) => {
    const capability = catalog(platform);
    expect(capability.audience).toEqual(['heart', 'subagent']);
    expect(capability.tool).toBe('portal_computer');
    const expected = new Set([...Object.values(methods), 'screenshot', 'focus', 'batch']);
    if (platform !== 'darwin') expected.delete('permissions');
    if (platform === 'linux') expected.delete('launch');
    expect(
      help(capability)
        .map(({ operation }: { operation: string }) => operation)
        .sort(),
    ).toEqual([...expected].map((name) => 'computer.' + name).sort());
    for (const name of expected) {
      const [{ inputSchema, toolExample }] = help(capability, name);
      expect(inputSchema.additionalProperties).toBe(false);
      expect(capability.prepare(toolExample)).toHaveProperty('execute');
    }
    const input = { snapshot_id: 'fixture', element: 4 };
    const observe = (extra: object) =>
      capability.prepare({ operation: 'computer.observe', input: { ...input, ...extra } });
    expect(
      observe({ screenshot: true, screenshot_format: 'png', screenshot_scale: 1 }),
    ).toHaveProperty('effect', 'read');
    expect(
      observe({
        screenshot: true,
        screenshot_format: 'jpeg',
        screenshot_max_edge: 1280,
        foreground: true,
      }),
    ).toHaveProperty('effect', 'execute');
    for (const selector of [{ app: 'Other' }, { window_id: 42 }, { window_index: 0 }])
      expect(() => observe(selector)).toThrow('invalid_parameter');
    if (platform === 'win32')
      expect(() =>
        capability.prepare({ operation: 'computer.focus', input: { ...input, foreground: false } }),
      ).toThrow('invalid_parameter');
  },
);

// Optional offline comparison. Read syntax only, never import or run the
// reference project's TypeScript. An unmapped method, flag or parameter fails.
const reference = process.env.COMPUTER_REFERENCE_ROOT;
if (reference)
  it('matches the checkout CLI options and RPC parameter schemas against actual Portal help', async () => {
    const ts = await import('typescript');
    const source = (file: string) =>
      ts.createSourceFile(
        file,
        readFileSync(path.join(reference, 'src', file), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
    const capability = catalog('darwin');
    const aliases: Record<string, string> = {
      id: 'permission',
      no_screenshot: 'screenshot',
      restore_window: 'foreground',
      tree_diff: 'changes_only',
      full_tree: 'changes_only',
      click_count: 'count',
      element_index: 'element',
      root_element_index: 'element',
      from_element_index: 'from_element',
      to_element_index: 'to_element',
      text_stdin: 'text',
      value_stdin: 'value',
      timeout: 'timeout_ms',
    };
    const verify = (method: string, fields: string[]) => {
      expect(methods, method).toHaveProperty(method);
      const [
        {
          inputSchema: { properties },
        },
      ] = help(capability, methods[method]);
      for (const field of fields) {
        const key = field.replace(/-/g, '_').replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
        if (key === 'worktree' || key === 'session') {
          expect(properties).not.toHaveProperty(key);
        } else if (method === 'wait' && ['enabled', 'text', 'window_title'].includes(key)) {
          expect(properties.condition.enum).toContain(field);
          expect(properties).toHaveProperty('query');
        } else if (
          properties.snapshot_id &&
          !properties.app &&
          ['app', 'window_id', 'window_index'].includes(key)
        ) {
          expect(properties).toHaveProperty('snapshot_id');
        } else {
          expect(properties, method + '.' + field).toHaveProperty(aliases[key] ?? key);
        }
      }
    };
    const cli = source('cli/specs/computer.ts');
    const flags = new Map<string, string[]>([['GLOBAL_FLAGS', []]]);
    const cliNames: string[] = [];
    const expand = (array: import('typescript').ArrayLiteralExpression) =>
      array.elements.flatMap((item) => {
        if (ts.isStringLiteral(item)) return [item.text];
        if (ts.isSpreadElement(item) && flags.has(item.expression.getText()))
          return flags.get(item.expression.getText())!;
        throw new Error('Unknown flag declaration ' + item.getText());
      });
    for (const stmt of cli.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const d of stmt.declarationList.declarations) {
        if (!d.initializer || !ts.isArrayLiteralExpression(d.initializer)) continue;
        if (d.name.getText() !== 'COMPUTER_COMMAND_SPECS') {
          flags.set(d.name.getText(), expand(d.initializer));
          continue;
        }
        for (const item of d.initializer.elements) {
          if (!ts.isObjectLiteralExpression(item)) throw new Error(item.getText());
          const fields = Object.fromEntries(
            item.properties
              .filter(ts.isPropertyAssignment)
              .filter((p) => ts.isArrayLiteralExpression(p.initializer))
              .map((p) => [
                p.name.getText(),
                p.initializer as import('typescript').ArrayLiteralExpression,
              ]),
          );
          const method = expand(fields.path)[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          cliNames.push(method);
          verify(method, expand(fields.allowedFlags));
        }
      }
    }
    expect(cliNames.sort()).toEqual(
      Object.keys(methods)
        .filter((k) => k !== 'permissionsStatus')
        .sort(),
    );

    const schemas = new Map<string, string[]>([['z', []]]);
    for (const file of ['computer-params', 'computer-schemas-params']) {
      for (const stmt of source('shared/rpc-contract/computer/' + file + '.ts').statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        for (const d of stmt.declarationList.declarations) {
          function scan(node: import('typescript').Node) {
            if (
              ts.isCallExpression(node) &&
              ts.isPropertyAccessExpression(node.expression) &&
              ['object', 'extend'].includes(node.expression.name.text) &&
              ts.isObjectLiteralExpression(node.arguments[0])
            ) {
              const parent = node.expression.expression.getText();
              const keys = node.arguments[0].properties.map((prop) => prop.name!.getText());
              schemas.set(d.name.getText(), [...schemas.get(parent)!, ...keys]);
              return;
            }
            ts.forEachChild(node, scan);
          }
          scan(d);
        }
      }
    }
    const rpcNames: string[] = [];
    function visit(node: import('typescript').Node) {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText() === 'defineMethod' &&
        ts.isObjectLiteralExpression(node.arguments[0])
      ) {
        const props = Object.fromEntries(
          node.arguments[0].properties
            .filter(ts.isPropertyAssignment)
            .map((p) => [p.name.getText(), p.initializer]),
        );
        const method = (props.name as import('typescript').StringLiteral).text.replace(
          /^computer\./,
          '',
        );
        rpcNames.push(method);
        verify(method, schemas.get(props.params.getText())!);
      }
      ts.forEachChild(node, visit);
    }
    visit(source('main/runtime/rpc/methods/computer/computer.ts'));
    expect(rpcNames.sort()).toEqual(
      Object.keys(methods)
        .filter((k) => k !== 'wait')
        .sort(),
    );
  });
