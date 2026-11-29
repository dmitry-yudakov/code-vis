import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readGitChangeGraph } from '@/server/repository/gitChangeGraph';
import { readFileDiff } from '@/server/repository/gitRepository';

let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
const write = (file: string, text: string) => writeFileSync(path.join(root, file), text);
const commit = () => {
  git('add', '.');
  git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.invalid', 'commit', '-qm', 'base');
};
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'codeai-change-graph-'));
  git('init', '-q');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('keeps disconnected changes and reports only directed, evidenced one-hop source edges', async () => {
  write('changed.ts', "import { value } from './helper';\nexport const total = value;\n");
  write('helper.ts', "export { third } from './third';\nexport const value = 1;\n");
  write('importer.ts', "// evidence is on line 2\nexport { total } from './changed';\n");
  write('third.ts', 'export const third = 3;\n');
  write('dupe.ts', '');
  write('dupe.js', '');
  write('deep.ts', 'export const value = ' + '('.repeat(2000) + '0' + ')'.repeat(2000));
  write('disconnected.txt', 'old\n');
  write('.gitignore', 'ignored.ts\n');
  commit();
  write('changed.ts', [
    "import { value } from './helper';",
    "// import fake from './third';",
    "const text = \"import fake from './third'\";",
    "import './dupe';",
    "import './dupe.js';",
    "import '@/third';",
    "void import('./third');",
    'export const total = value + 1;',
  ].join('\n'));
  write('disconnected.txt', 'new\n');
  write('ignored.ts', "import './changed';\n");
  symlinkSync(path.join(root, 'importer.ts'), path.join(root, 'linked.ts'));
  const graph = await readGitChangeGraph(root);
  expect(graph.files.map(file => file.path)).toEqual(['changed.ts', 'disconnected.txt', 'linked.ts']);
  expect(graph.edges).toEqual([
    { from: 'changed.ts', to: 'helper.ts', line: 1, specifier: './helper' },
    { from: 'importer.ts', to: 'changed.ts', line: 2, specifier: './changed' },
  ]);
  expect(graph.notices.join(' ')).toContain('2 source files skipped');
});

it('omits ambiguous declaration counterparts and links unique extensionless declarations', async () => {
  const imports = [
    "import { declared } from './model';",
    "import './model.js';",
    "import './directory';",
    "import './directory/index.js';",
    "import './component.jsx';",
    "import './other-component.jsx';",
    "import './module.mjs';",
    "import './common.cjs';",
    "import type { Named } from './types';",
    "import type { Indexed } from './index-types';",
    "import './unique.js';",
  ].join('\n');
  for (const directory of ['directory', 'index-types']) mkdirSync(path.join(root, directory));
  write('model.d.ts', 'export const declared: string;\n');
  write('model.js', 'export const declared = "runtime";\n');
  write('types.d.ts', 'export type Named = string;\n');
  write('index-types/index.d.ts', 'export type Indexed = number;\n');
  for (const file of [
    'directory/index.js', 'directory/index.d.ts', 'component.jsx', 'component.d.ts',
    'other-component.jsx', 'other-component.ts', 'module.mjs', 'module.d.mts',
    'common.cjs', 'common.d.cts', 'unique.js',
  ]) write(file, 'export {};\n');
  write('consumer.ts', `${imports}\nexport const value = declared;\n`);
  commit();
  write('consumer.ts', `${imports}\nexport const value = declared.toUpperCase();\n`);

  const graph = await readGitChangeGraph(root);
  expect(graph.files.map(file => file.path)).toEqual(['consumer.ts']);
  expect(graph.edges).toEqual([
    { from: 'consumer.ts', to: 'types.d.ts', line: 9, specifier: './types' },
    { from: 'consumer.ts', to: 'index-types/index.d.ts', line: 10, specifier: './index-types' },
    { from: 'consumer.ts', to: 'unique.js', line: 11, specifier: './unique.js' },
  ]);
});

it('requires explicit extensions for module-specific files and directory indexes', async () => {
  const extensions = ['mts', 'cts', 'mjs', 'cjs'];
  for (const extension of extensions) {
    mkdirSync(path.join(root, `${extension}-folder`));
    write(`${extension}-folder/index.${extension}`, 'export {};\n');
  }
  write('types.d.ts', 'export type Named = string;\n');
  // The direct fixtures each have a different basename so ambiguity cannot mask a false edge.
  const direct = ['esm.mts', 'common.cts', 'module.mjs', 'script.cjs'];
  for (const file of direct) write(file, 'export {};\n');
  const imports = [
    ...direct.map(file => `import './${file.split('.')[0]}';`),
    ...extensions.map(extension => `import './${extension}-folder';`),
    "import type { Named } from './types';",
    "import './esm.mts';",
    "import './cjs-folder/index.cjs';",
  ].join('\n');
  write('consumer.ts', `${imports}\nexport const value: Named = 'before';\n`);
  commit();
  write('consumer.ts', `${imports}\nexport const value: Named = 'after';\n`);

  const graph = await readGitChangeGraph(root);
  expect(graph.files.map(file => file.path)).toEqual(['consumer.ts']);
  expect(graph.edges).toEqual([
    { from: 'consumer.ts', to: 'types.d.ts', line: 9, specifier: './types' },
    { from: 'consumer.ts', to: 'esm.mts', line: 10, specifier: './esm.mts' },
    { from: 'consumer.ts', to: 'cjs-folder/index.cjs', line: 11, specifier: './cjs-folder/index.cjs' },
  ]);
});

it('keeps deleted and renamed Git paths and opens actual removal and rename patches', async () => {
  write('removed.ts', "import './helper';\nexport const removed = 42;\n");
  write('helper.ts', 'export const helper = 1;\n');
  write('renamed-from.ts', "import './helper';\nexport const moved = 1;\n");
  write('importer.ts', "import './removed';\n");
  commit();
  git('rm', 'removed.ts');
  git('mv', 'renamed-from.ts', 'renamed-to.ts');

  const graph = await readGitChangeGraph(root);
  expect(graph.files).toEqual([
    expect.objectContaining({ path: 'removed.ts', status: 'deleted' }),
    expect.objectContaining({ path: 'renamed-to.ts', previousPath: 'renamed-from.ts', status: 'renamed' }),
  ]);
  expect(graph.edges).toEqual([{ from: 'renamed-to.ts', to: 'helper.ts', line: 1, specifier: './helper' }]);
  expect((await readFileDiff(root, graph.files[0])).staged).toContain('-export const removed = 42;');
  expect((await readFileDiff(root, graph.files[1])).staged).toContain('rename from renamed-from.ts\nrename to renamed-to.ts');
});

it('returns every changed file independently of supported evidence', async () => {
  expect(await readGitChangeGraph(root)).toEqual({ files: [], edges: [], notices: [] });
  for (let i = 0; i < 40; i++) write(`changed-${i}.md`, 'change\n');
  const graph = await readGitChangeGraph(root);
  expect(graph.files).toHaveLength(40);
  expect(graph.edges).toEqual([]);
  expect(graph.notices).toEqual([]);
});

it('keeps the full inventory when the confirmed edge budget is exhausted', async () => {
  write('shared.ts', 'export const value = 1;\n');
  for (let i = 0; i < 70; i++) write(`importer-${i}.ts`, "export { value } from './shared';\n");
  const graph = await readGitChangeGraph(root);
  expect(graph.files).toHaveLength(71);
  expect(graph.edges).toHaveLength(64);
  expect(graph.notices).toContain('The scan shows up to 64 changed-file links and 64 unchanged-context links.');
});
