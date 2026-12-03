import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { worktreeName } from '@/shared/worktreeDisplay';
import type { CheckoutSummary, ServerCheckout } from '@/shared/types';
import { getConfig, type AppConfig } from '@/server/config';
import { readWorktreeRecords, reconcileWorktrees, resolveManagedWorktree, worktreeSummary, sourceWorktreeCapability, worktreeCapability } from './managedWorktrees';

const REPOSITORY_MARKERS = [
  '.git', 'package.json', 'tsconfig.json', 'jsconfig.json', 'yarn.lock', 'package-lock.json',
  'pnpm-lock.yaml', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml',
];
const IGNORED = new Set(['node_modules', 'dist', 'build', 'coverage', '.next', '.next-e2e', 'out', 'target']);
const FILE_RECHECK_DISCOVERY_MS = 30_000;

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function isRepository(directory: string): Promise<boolean> {
  const names = new Set((await readdir(directory).catch(() => [])).map((entry) => entry.toString()));
  return REPOSITORY_MARKERS.some((marker) => names.has(marker));
}

async function childDirectories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED.has(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

function checkoutId(realPath: string): string {
  return createHash('sha256').update(realPath).digest('base64url').slice(0, 22);
}

export class CheckoutRegistry {
  private discovery?: { root: string; completedAt: number; checkouts: ReadonlyMap<string, ServerCheckout> };

  constructor(
    private readonly configuredRoot: string,
    private readonly discoveryDepth = 1,
    private readonly config?: AppConfig,
  ) {
    if (!Number.isSafeInteger(discoveryDepth) || discoveryDepth < 1 || discoveryDepth > 10) {
      throw new Error('Repository discovery depth must be an integer between 1 and 10');
    }
  }

  async refresh(): Promise<ServerCheckout[]> {
    const root = await realpath(this.configuredRoot);
    if (!(await stat(root)).isDirectory()) throw new Error('Repositories root is not a directory');

    const candidates: Array<{ realPath: string; relativePath: string }> = [];
    if (await isRepository(root)) {
      candidates.push({ realPath: root, relativePath: '.' });
    }
    // A marker on the root must not hide already bound descendant checkouts.
    const immediateChildren = await childDirectories(root);
    const queue = immediateChildren.map((name) => ({ directory: path.join(root, name), depth: 1 }));
    while (queue.length) {
      const current = queue.shift()!;
      const candidate = await realpath(current.directory).catch(() => undefined);
      if (candidate !== current.directory || !isContained(root, candidate)) continue;
      if (await isRepository(candidate)) {
        candidates.push({ realPath: candidate, relativePath: path.relative(root, candidate).split(path.sep).join('/') });
      }
      if (current.depth >= this.discoveryDepth) continue;
      const nested = await childDirectories(candidate).catch(() => []);
      queue.push(...nested.map((name) => ({ directory: path.join(candidate, name), depth: current.depth + 1 })));
    }
    if (!candidates.length) {
      for (const name of immediateChildren) {
        const directory = path.join(root, name);
        const candidate = await realpath(directory).catch(() => undefined);
        if (candidate === directory && isContained(root, candidate)) candidates.push({ realPath: candidate, relativePath: name });
      }
    }

    const checkouts = new Map<string, ServerCheckout>();
    for (const candidate of candidates.sort((a, b) => a.relativePath.localeCompare(b.relativePath))) {
      if (this.config?.worktreesRoot && candidate.realPath !== this.config.worktreesRoot && isContained(this.config.worktreesRoot, candidate.realPath)) continue;
      const checkout: ServerCheckout = {
        id: checkoutId(candidate.realPath),
        name: candidate.relativePath === '.' ? path.basename(candidate.realPath) : candidate.relativePath,
        relativePath: candidate.relativePath,
        realPath: candidate.realPath,
      };
      checkouts.set(checkout.id, checkout);
    }
    if (this.config?.worktreesRoot) {
      for (const record of await readWorktreeRecords(this.config.dataDir)) {
        checkouts.delete(checkoutId(record.destination)); // A verified directory has a single selectable identity.
        let checkout: ServerCheckout;
        try { checkout = await resolveManagedWorktree(record, this.config); }
        catch (error) {
          checkout = { ...await worktreeSummary(record, this.config.dataDir), realPath: record.destination,
            unavailableReason: error instanceof Error ? error.message.slice(0, 500) : 'Managed worktree is unavailable.' };
        }
        checkouts.set(checkout.id, checkout);
      }
    }
    this.discovery = { root, completedAt: performance.now(), checkouts };
    return [...checkouts.values()];
  }

  async list(): Promise<CheckoutSummary[]> {
    const checkouts = await this.refresh();
    const capability = this.config?.worktreesRoot ? await worktreeCapability(this.config, checkouts.filter((checkout) => !checkout.worktree)) : undefined;
    return Promise.all(checkouts.map(async ({ realPath, ...summary }) => ({ ...summary,
      ...(summary.worktree ? { worktree: { ...summary.worktree, name: worktreeName(summary.worktree, summary.branch) } } : {}),
      ...(capability ? { worktreeCreation: await sourceWorktreeCapability({ realPath, ...summary }, capability, this.config) } : {}),
    })));
  }

  async resolveMany(ids: string[]): Promise<ServerCheckout[]> {
    if (this.config?.worktreesRoot) await reconcileWorktrees(this.config);
    const checkouts = new Map((await this.refresh()).map((checkout) => [checkout.id, checkout]));
    const rootRealPath = await realpath(this.configuredRoot);
    return Promise.all(ids.map(async (id) => {
      const checkout = checkouts.get(id);
      if (!checkout) throw new Error('Unknown checkout');
      return this.verifyCheckout(checkout, rootRealPath);
    }));
  }

  /** Use recent discovery for file rechecks while proving the selected checkout on each read. */
  async resolveForFileRecheck(id: string): Promise<ServerCheckout> {
    const discovery = this.discovery;
    const checkout = discovery?.checkouts.get(id);
    if (discovery && checkout && performance.now() - discovery.completedAt < FILE_RECHECK_DISCOVERY_MS) {
      const root = await realpath(this.configuredRoot);
      if (root === discovery.root) {
        const verified = await this.verifyCheckout(checkout, root);
        // Marker-free fallback checkouts depend on discovery across the configured root.
        if (verified.worktree || await isRepository(verified.realPath)) return verified;
      }
    }
    return this.resolve(id);
  }

  private async verifyCheckout(checkout: ServerCheckout, rootRealPath: string): Promise<ServerCheckout> {
    if (checkout.worktree) {
      const record = (await readWorktreeRecords(this.config!.dataDir)).find((item) => item.checkoutId === checkout.id);
      if (!record) throw new Error('Managed checkout is no longer registered.');
      return resolveManagedWorktree(record, this.config!);
    }
    const current = await realpath(checkout.realPath);
    if (!isContained(rootRealPath, current) || current !== checkout.realPath) {
      throw new Error('Checkout no longer resolves within the configured repositories root');
    }
    return checkout;
  }

  async resolve(id: string): Promise<ServerCheckout> {
    return (await this.resolveMany([id]))[0];
  }
}

let singleton: CheckoutRegistry | undefined;
let singletonKey: string | undefined;

export function getCheckoutRegistry(root: string, discoveryDepth = 1): CheckoutRegistry {
  const config = getConfig();
  const key = `${root}\0${discoveryDepth}\0${config.dataDir}\0${config.worktreesRoot}`;
  if (!singleton || singletonKey !== key) {
    singleton = new CheckoutRegistry(root, discoveryDepth, config);
    singletonKey = key;
  }
  return singleton;
}
