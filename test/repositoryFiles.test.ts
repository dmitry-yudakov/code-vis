import { mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { listRepositoryDirectory, readRepositoryFile, readRepositoryDownload, revealRepositoryFile } from '@/server/repository/repositoryFiles';
import * as boundedText from '@/server/boundedTextFile';
import { runRegistry } from '@/server/runs/runRegistry';

const roots: string[] = [];
async function root() {
  const value = await mkdtemp(path.join(os.tmpdir(), 'codeai-files-'));
  roots.push(value);
  return value;
}
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(value => rm(value, { recursive: true, force: true }))); });

it('browses an ordinary folder lazily, including unchanged, untracked and dot files', async () => {
  const directory = await root();
  await mkdir(path.join(directory, 'docs'));
  await mkdir(path.join(directory, '.git'));
  await writeFile(path.join(directory, 'README.md'), '# Project');
  await writeFile(path.join(directory, '.gitignore'), 'build');
  await writeFile(path.join(directory, 'docs', 'a.md'), 'Details');
  expect(await listRepositoryDirectory(directory, '')).toEqual({ path: '', entries: [
    { name: 'docs', kind: 'directory' }, { name: '.gitignore', kind: 'file' }, { name: 'README.md', kind: 'file' },
  ] });
  expect(await listRepositoryDirectory(directory, 'docs')).toEqual({ path: 'docs', entries: [{ name: 'a.md', kind: 'file' }] });
  expect(await readRepositoryFile(directory, 'docs/../README.md')).toEqual({ path: 'README.md', text: '# Project' });
  expect(await readRepositoryFile(directory, path.join(directory, 'README.md'))).toEqual({ path: 'README.md', text: '# Project' });
});

it('rejects paths outside the resolved checkout, metadata, and symbolic links', async () => {
  const directory = await root();
  const outside = await root();
  await writeFile(path.join(outside, 'secret'), 'outside');
  await mkdir(path.join(directory, '.git'));
  await writeFile(path.join(directory, '.git', 'config'), 'private');
  await symlink(outside, path.join(directory, 'linked'));
  await symlink(path.join(outside, 'secret'), path.join(directory, 'linked-file'));
  for (const file of [path.join(outside, 'secret'), '../secret', '.git/config', 'linked/secret', 'linked-file', 'a\0b']) {
    await expect(readRepositoryFile(directory, file)).rejects.toThrow();
  }
  for (const entry of ['../', '.git', 'linked']) await expect(listRepositoryDirectory(directory, entry)).rejects.toThrow();
  expect((await listRepositoryDirectory(directory, '')).entries).toEqual([]);
});

it('reads whole bounded UTF-8 files and explains missing, binary, oversized and directory targets', async () => {
  const directory = await root();
  await writeFile(path.join(directory, 'empty'), '');
  await writeFile(path.join(directory, 'binary'), Buffer.from([0, 1]));
  await writeFile(path.join(directory, 'large'), 'a'.repeat(512 * 1024 + 1));
  expect((await readRepositoryFile(directory, 'empty')).text).toBe('');
  await expect(readRepositoryFile(directory, 'missing')).rejects.toMatchObject({ status: 404 });
  await expect(readRepositoryFile(directory, 'binary')).rejects.toThrow(/UTF-8/);
  await expect(readRepositoryFile(directory, 'large')).rejects.toThrow(/512 KiB/);
  await expect(readRepositoryFile(directory, '.')).rejects.toThrow(/regular file/);
  await writeFile(path.join(directory, 'large'), 'recovered');
  expect((await readRepositoryFile(directory, 'large')).text).toBe('recovered');
});

it('sends one verified file URI to the local file manager and reports launch failure', async () => {
  const directory = await root();
  const tools = await root();
  const filename = 'a "file" #1.txt';
  const log = path.join(tools, 'arguments');
  const command = path.join(tools, 'gdbus');
  await writeFile(path.join(directory, filename), 'source');
  await symlink(path.join(directory, filename), path.join(directory, 'linked'));
  await writeFile(command, '#!/bin/sh\nprintf "%s\\n" "$@" > "$CODEAI_TEST_FILE_MANAGER_LOG"\n', { mode: 0o700 });
  vi.stubEnv('PATH', tools);
  vi.stubEnv('CODEAI_TEST_FILE_MANAGER_LOG', log);
  try {
    for (const invalid of ['linked', '..', '.', 'missing']) await expect(revealRepositoryFile(directory, invalid)).rejects.toThrow();
    await expect(readFile(log)).rejects.toMatchObject({ code: 'ENOENT' });
    await revealRepositoryFile(directory, filename);
    const args = (await readFile(log, 'utf8')).trimEnd().split('\n');
    expect(args.slice(-3)).toEqual([
      'org.freedesktop.FileManager1.ShowItems', `["file://${directory}/a%20%22file%22%20%231.txt"]`, '""',
    ]);
    await writeFile(command, '#!/bin/sh\nexit 1\n');
    await expect(revealRepositoryFile(directory, filename)).rejects.toMatchObject({ status: 503 });
  } finally { vi.unstubAllEnvs(); }
});

it('reads a bounded repository archive with the same path and checkout protections as a file', async () => {
  const directory = await root();
  const downloads = await root();
  const file = 'shipping notes (2).zip';
  const contents = Buffer.from([80, 75, 5, 6, 0, 255]);
  await writeFile(path.join(directory, file), contents);
  expect((await readRepositoryDownload(directory, file)).bytes).toEqual(new Uint8Array(contents));
  await writeFile(path.join(downloads, 'pack.zip'), contents);
  await symlink(downloads, path.join(directory, 'remote'));
  await mkdir(path.join(directory, '.git'));
  await writeFile(path.join(directory, '.git', 'pack.zip'), contents);
  for (const target of [path.join(downloads, 'pack.zip'), 'remote/pack.zip', '.git/pack.zip', 'absent.zip']) {
    await expect(readRepositoryDownload(directory, target)).rejects.toThrow();
  }
  await writeFile(path.join(directory, 'ordinary-story.txt'), 'unchanged');
  await expect(readRepositoryDownload(directory, 'ordinary-story.txt')).rejects.toThrow();
  const release = runRegistry.acquireCheckoutWrite(directory)!;
  try { await expect(readRepositoryDownload(directory, file)).rejects.toMatchObject({ status: 409 }); }
  finally { release(); }
  await truncate(path.join(directory, file), 64 * 1024 * 1024 + 1);
  await expect(readRepositoryDownload(directory, file)).rejects.toThrow(/64 MiB/);
});

it('fails explicitly when one directory has more than 2000 entries', async () => {
  const directory = await root();
  await Promise.all(Array.from({ length: 2001 }, (_, index) => writeFile(path.join(directory, `${index}.txt`), '')));
  await expect(listRepositoryDirectory(directory, '')).rejects.toThrow(/2,000/);
});

it('honors recovery ownership and releases successful and failed reads for later recovery', async () => {
  const directory = await root();
  await writeFile(path.join(directory, 'file.txt'), 'content');
  const release = runRegistry.acquireCheckoutWrite(directory)!;
  try {
    await expect(readRepositoryFile(directory, 'file.txt')).rejects.toMatchObject({ status: 409 });
    await expect(listRepositoryDirectory(directory, '')).rejects.toMatchObject({ status: 409 });
  } finally { release(); }
  await readRepositoryFile(directory, 'file.txt');
  await listRepositoryDirectory(directory, '');
  await expect(readRepositoryFile(directory, 'missing.txt')).rejects.toThrow();
  await expect(listRepositoryDirectory(directory, 'missing')).rejects.toThrow();
  const recover = runRegistry.acquireCheckoutWrite(directory);
  expect(recover).toBeTypeOf('function');
  recover?.();
});

it('refuses replaced checkout roots and platforms without open-handle proof', async () => {
  const directory = await root();
  const outside = await root();
  await writeFile(path.join(outside, 'secret'), 'outside');
  await rename(directory, directory + '-old');
  roots.push(directory + '-old');
  await symlink(outside, directory);
  await expect(readRepositoryFile(directory, 'secret')).rejects.toThrow(/location changed/);
  await expect(listRepositoryDirectory(directory, '')).rejects.toThrow(/location changed/);
  vi.spyOn(boundedText, 'namesOpenFiles').mockReturnValue(false);
  await expect(readRepositoryFile(outside, 'secret')).rejects.toThrow(/Linux/);
  await expect(listRepositoryDirectory(outside, '')).rejects.toThrow(/Linux/);
});
