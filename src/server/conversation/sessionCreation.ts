import type { AppConfig } from '@/server/config';
import { getCheckoutRegistry } from '@/server/repository/checkoutRegistry';
import { createManagedWorktree } from '@/server/repository/managedWorktrees';
import { getDockerRuntime } from '@/server/execution/dockerRuntime';
import { validateDockerCheckout } from '@/server/execution/dockerProfile';
import { getSessionStore, SessionStoreError } from '@/server/storage/sessionStore';
import { creationFingerprint, replaySessionCreation, withSessionCreationLock, type SessionCreationRequest } from '@/server/storage/creationRequests';
import { projectWorktreeCheckout } from '@/shared/worktreeDisplay';
import type { ActivityActor } from '@/shared/activityLog';

export async function createRequestedSession(request: SessionCreationRequest, config: AppConfig, beforeCreate?: () => Promise<void>, actor?: ActivityActor) {
  if (request.checkoutMode === 'worktree') return createManagedWorktree(request, config, beforeCreate, actor);
  return withSessionCreationLock(config.dataDir, async () => {
    const prior = await replaySessionCreation(request, config);
    if (prior) return prior;
    await beforeCreate?.();
    const store = getSessionStore(config.dataDir, config.hostLabel);
    const source = request.sourceSessionId ? await store.getSession(request.sourceSessionId) : undefined;
    const project = request.projectId ? await store.getProject(request.projectId) : undefined;
    const registry = getCheckoutRegistry(config.repositoriesRoot, config.repositoryDiscoveryDepth);
    let destination;
    let repositories;
    if (request.existingWorktreeId) {
      const primary = project?.repositories[0];
      const selected = projectWorktreeCheckout(await registry.list(), project?.id, request.existingWorktreeId);
      if (!project || project.archivedAt || project.repositories.length !== 1 || primary?.role !== 'primary'
        || primary.hostId !== (await store.host()).id || !selected || selected.worktree?.originCheckoutId !== primary.checkoutId) {
        throw new SessionStoreError('conflict', 'This worktree is no longer available for the selected project.');
      }
      destination = await registry.resolve(selected.id);
      if (destination.worktree?.id !== request.existingWorktreeId || destination.worktreeProjectId !== project.id) {
        throw new SessionStoreError('conflict', 'The selected worktree changed. Refresh the project and try again.');
      }
      repositories = [{ ...primary, checkoutId: destination.id }];
    }
    if (request.checkoutId) await registry.resolve(request.checkoutId);
    if (request.execution === 'docker') {
      const health = await getDockerRuntime(config).health();
      if (!health.available) throw new SessionStoreError('conflict', health.message || 'Docker is unavailable.');
      const host = await store.host();
      const bindings = repositories || source?.repositories || project?.repositories || (request.checkoutId ? [{
        checkoutId: request.checkoutId, role: 'primary', hostId: host.id,
      }] : []);
      if (bindings.length !== 1 || bindings[0].role !== 'primary' || bindings[0].hostId !== host.id) {
        throw new Error('Docker requires exactly one primary repository on this machine.');
      }
      await validateDockerCheckout((await registry.resolve(bindings[0].checkoutId)).realPath, config);
    }
    await beforeCreate?.();
    return store.createSession({ ...request, ...(destination ? { worktree: destination.worktree, repositories, expectedProjectRevision: project!.revision } : {}), beforeSave: beforeCreate, activityActor: actor, ...(source ? { expectedSourceRevision: source.revision } : {}),
      ...(request.creationRequestId ? { creationReceipt: { requestId: request.creationRequestId, fingerprint: creationFingerprint(request),
        ...(request.mcpLaunchFingerprint ? { mcpLaunchFingerprint: request.mcpLaunchFingerprint } : {}) } } : {}) });
  });
}
