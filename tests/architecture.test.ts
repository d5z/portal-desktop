import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const root = path.resolve("desktop");
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory()
      ? sources(file)
      : /\.(?:ts|tsx|js)$/.test(file)
        ? [file]
        : [];
  });
}
const runtimeInTypes: string[] = [];
const edges = ["main", "preload", "renderer", "shared"].flatMap((layer) =>
  sources(path.join(root, layer)).flatMap((file) => {
    const imports: { specifier: string; typeOnly: boolean }[] = [];
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    if (path.basename(file) === "types.ts") {
      for (const statement of source.statements) {
        if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) ||
            (ts.isModuleDeclaration(statement) && statement.flags & ts.NodeFlags.GlobalAugmentation) ||
            (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) ||
            (ts.isExportDeclaration(statement) && statement.isTypeOnly)) continue;
        runtimeInTypes.push(path.relative(root, file) + ": " + statement.getText(source).slice(0, 80));
      }
    }
    function visit(node: ts.Node) {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        imports.push({
          specifier: node.moduleSpecifier.text,
          typeOnly: ts.isImportDeclaration(node)
            ? !!node.importClause?.isTypeOnly
            : node.isTypeOnly,
        });
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          node.expression.getText(source) === "require") &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      )
        imports.push({ specifier: node.arguments[0].text, typeOnly: false });
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        imports.push({ specifier: node.argument.literal.text, typeOnly: true });
      ts.forEachChild(node, visit);
    }
    visit(source);
    return imports.map(({ specifier, typeOnly }) => ({
      typeOnly,
      layer,
      source: path.relative(root, file).replaceAll(path.sep, "/"),
      specifier,
      target: specifier.startsWith(".")
        ? path
            .relative(root, path.resolve(path.dirname(file), specifier))
            .replaceAll(path.sep, "/")
        : specifier,
    }));
  }),
);
const nodeImport = (specifier: string) =>
  specifier.startsWith("node:") || builtinModules.includes(specifier);

test("types.ts contains only type declarations and type-only imports and exports", () => {
  expect(runtimeInTypes).toEqual([]);
});

test("renderer cannot import privileged process code or Node/Electron APIs", () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === "renderer" &&
        (/^(?:main|preload)\//.test(edge.target) ||
          edge.specifier === "electron" ||
          nodeImport(edge.specifier)),
    ),
  ).toEqual([]);
});

test("main and preload do not depend on renderer implementation", () => {
  expect(
    edges.filter(
      (edge) =>
        ["main", "preload"].includes(edge.layer) &&
        edge.target.startsWith("renderer/"),
    ),
  ).toEqual([]);
});

test("shared contracts and renderer utilities do not depend on feature implementations", () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === "shared" &&
        (/^(?:main|preload|renderer)\//.test(edge.target) ||
          edge.specifier === "electron" ||
          nodeImport(edge.specifier)),
    ),
  ).toEqual([]);
  expect(
    edges.filter(
      (edge) =>
        edge.source.startsWith("renderer/shared/") &&
        edge.target.startsWith("renderer/") &&
        !edge.target.startsWith("renderer/shared/"),
    ),
  ).toEqual([]);
});

test("feature models, services, runtimes and history remain independent of React components and hooks", () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === "renderer" &&
        /\/(?:models|services|runtime|history)\//.test(edge.source) &&
        (/\/(?:components|hooks)\//.test(edge.target) ||
          /^react(?:-dom)?(?:\/|$)/.test(edge.specifier)),
    ),
  ).toEqual([]);
});

test("main features cannot import the process entry or composition root", () => {
  expect(
    edges.filter(
      (edge) =>
        edge.layer === "main" &&
        (edge.target === "main/main" ||
          (edge.target === "main/app/bootstrap" && edge.source !== "main/main.ts")),
    ),
  ).toEqual([]);
});


test("renderer pure utilities and icon assets do not import UI or feature state", () => {
  expect(edges.filter(edge =>
    /renderer\/shared\/(?:lib|icons)\//.test(edge.source) &&
    (/\/(?:components|hooks|models|services)\//.test(edge.target) ||
      /\.(?:s?css)$/.test(edge.specifier))
  )).toEqual([]);
});

test("renderer features do not load the shell and previews do not load Home", () => {
  expect(edges.filter(edge =>
    edge.layer === "renderer" && !edge.typeOnly && (
      (edge.target.startsWith("renderer/app/") &&
        !edge.source.startsWith("renderer/app/") && edge.source !== "renderer/main.tsx") ||
      (edge.source.startsWith("renderer/preview/") && edge.target.startsWith("renderer/home/"))
    )
  )).toEqual([]);
});

test("platform and agent adapters stay independent of orchestration", () => {
  expect(edges.filter(edge =>
    (edge.source.startsWith("main/platform/") && /^main\/(?!platform\/)/.test(edge.target)) ||
    (edge.source.startsWith("main/agent-bridge/") && /^main\/(?:work|portal|app)\//.test(edge.target)) ||
    (edge.source.startsWith("main/subagent/") && /^main\/portal\/(?:supervisor|controller)/.test(edge.target))
  )).toEqual([]);
});

test("Work storage, execution rules and plugin views stay independent of transport", () => {
  expect(edges.filter(edge =>
    /^(?:main\/work\/(?:items|projects|execution|plugin-views)|shared\/work\/(?:domain|types|view))\.ts$/.test(edge.source) &&
    /^(?:main\/work\/network|shared\/work\/transport)(?:\.ts)?$/.test(edge.target)
  )).toEqual([]);
});

test("Work queries and execution never load request handlers", () => {
  expect(edges.filter(edge =>
    !edge.typeOnly && /^main\/work\/(queries|runs)\//.test(edge.source) && (
      /^main\/work\/(routes\/|network$|context$)/.test(edge.target) ||
      (edge.source.startsWith("main/work/queries/") && edge.target.startsWith("main/work/runs/"))
    )
  )).toEqual([]);
});

test("feature modules do not load their owning controllers", () => {
  const boundaries = [
    [/^main\/portal\/(command|runner)\.ts$/, "main/portal/background"],
    [/^renderer\/chat\/(history|runtime)\//, "renderer/chat/runtime/stream"],
    [/^renderer\/town\/models\//, "renderer/town/models/town"],
    [/^renderer\/app\/models\//, "renderer/app/models/app"],
  ] as const;
  expect(edges.filter(edge => !edge.typeOnly && boundaries.some(([source, target]) =>
    source.test(edge.source) && edge.target === target
  ))).toEqual([]);
});

test("test commands in scripts and workflows resolve to existing files", () => {
  const files = [
    "package.json",
    "scripts/test-all.mjs",
    "scripts/test-windows-upgrade.ps1",
    ...readdirSync(".github/workflows").filter(name => /\.ya?ml$/.test(name))
      .map(name => path.join(".github/workflows", name)),
  ];
  const missing = files.flatMap(file =>
    [...readFileSync(file, "utf8").matchAll(/\btests\/[\w/-]+(?:\.test\.ts|\.mjs)\b/g)]
      .filter(([entry]) => !existsSync(entry))
      .map(([entry]) => ({ file, entry }))
  );
  expect(missing).toEqual([]);
});
