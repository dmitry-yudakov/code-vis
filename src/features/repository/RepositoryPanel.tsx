'use client';

import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';

import { useId, useState, type ReactNode } from 'react';

import { RepositoryChangesView, pushOffer } from './RepositoryChangesView';
import { RepositoryChangeGraph } from './RepositoryChangeGraph';
import { RepositoryHistoryView } from './RepositoryHistoryView';
import { useRepositoryHistory } from './useRepositoryHistory';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { useRepositoryFiles } from './RepositoryFilesProvider';
import { RepositorySidebar } from './RepositorySidebar';
import type { GitReviewComparison } from '@/shared/gitChangeGraph';
import type { GitChangedFile } from '@/shared/types';
import type { SideTab } from '@/features/shell/panelLayout';
import type { useRepositoryChanges } from './useRepositoryChanges';
import { RepositoryFilesView } from './RepositoryFilesView';
import { RepositoryBranchPicker } from './RepositoryBranchPicker';

/**
 * Repository-view composition point; each view owns its data controller.
 */
export function RepositoryPanel({ checkoutId, repositoryName, manager, history, reports, changes, open, visible = open, tab, onPush, paneControl, apiBase = '/api' }: {
  checkoutId?: string;
  repositoryName: string;
  manager?: ReactNode;
  history: ReactNode;
  reports?: ReactNode;
  changes: ReturnType<typeof useRepositoryChanges>;
  open: boolean;
  visible?: boolean;
  tab: SideTab;
  paneControl?: ReactNode;
  apiBase?: string;
  onPush?(): void;
}) {
  const [view, setView] = useState<'changes' | 'history'>('changes');
  const [filesRevision, setFilesRevision] = useState(0);
  const [switching, setSwitching] = useState(false);
  const id = useId();
  const repositoryShown = tab === 'changes' || (tab === 'reports' && !reports);
  const gitHistory = useRepositoryHistory(checkoutId || '', visible && repositoryShown && view === 'history', changes.revision, apiBase);
  const offer = changes.tree && !changes.error && onPush ? pushOffer(changes.tree) : undefined;
  const fileTabs = useRepositoryFiles();
  const selectChangedFile = (file: GitChangedFile, comparison?: GitReviewComparison) => {
    if (!comparison) changes.selectPath(file.path);
    if (checkoutId) fileTabs?.openDiff(checkoutId, file, comparison);
  };

  return (
    <RepositorySidebar
      repositoryName={repositoryName}
      manager={manager}
      history={history}
      reports={reports}
      files={checkoutId ? <RepositoryFilesView key={`${apiBase}:${checkoutId}`} checkoutId={checkoutId} apiBase={apiBase}
        active={visible && tab === 'files'} revision={changes.revision + filesRevision} />
        : <div className="repository-state"><strong>No repository attached</strong><p>Choose a repository above to get started.</p></div>}
      open={open}
      tab={tab}
      paneControl={paneControl}
      actions={tab === 'files'
        ? <IconButton type="button" aria-label="Refresh files" title="Refresh files" onClick={() => setFilesRevision(value => value + 1)}><ShellIcon name="refresh" /></IconButton>
        : <IconButton className="repository-refresh-button" type="button" aria-label="Refresh Git status" title="Refresh repository" disabled={changes.loading || gitHistory.loading} onClick={changes.refresh}><ShellIcon name="refresh" /></IconButton>}

    >
      {checkoutId ? (
        <div className="repository-git-view">
          {changes.tree?.isRepository && <div className="git-branch-summary" aria-label="Current branch">
            <ShellIcon name="changes" />
            {apiBase === '/api' ? <RepositoryBranchPicker key={`${apiBase}:${checkoutId}`} checkoutId={checkoutId}
              repositoryName={repositoryName} branch={changes.tree.branch} disabled={switching || changes.mutating || changes.pushing || changes.loading || Boolean(changes.error)}
              onRefresh={changes.refresh} onBusyChange={setSwitching} />
              : <strong title={changes.tree.branch}>{changes.tree.branch || 'Unknown branch'}</strong>}
            {(changes.tree.ahead || changes.tree.behind) ? <em aria-label={`${changes.tree.ahead || 0} commits ahead, ${changes.tree.behind || 0} behind`}>{changes.tree.ahead ? `↑${changes.tree.ahead}` : ''}{changes.tree.ahead && changes.tree.behind ? ' ' : ''}{changes.tree.behind ? `↓${changes.tree.behind}` : ''}</em> : null}
            {offer && <Button type="button" variant="outlined" title={offer.description} aria-label={offer.description} disabled={switching || changes.mutating || changes.pushing || changes.loading} onClick={onPush}>{changes.pushing ? `${offer.label}ing…` : offer.label}</Button>}
          </div>}
          <Tabs value={view} onChange={(_, value: 'changes' | 'history') => setView(value)} aria-label="Repository views" className="repository-view-tabs">
            <Tab value="changes" label={changes.tree?.files.length ? `Changes (${changes.tree.files.length})` : 'Changes'} id={`${id}-changes`} aria-controls={`${id}-panel`} />
            <Tab value="history" label="History" id={`${id}-history`} aria-controls={`${id}-panel`} />
          </Tabs>
          {view === 'history' && changes.error && <Alert severity="warning" sx={{ mx: 1.5, my: 1 }}>Git status unavailable: {changes.error}</Alert>}
          <div className="repository-tab-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${view}`} tabIndex={0}>
            {view === 'history' ? <RepositoryHistoryView key={`${apiBase}:${checkoutId}`} {...gitHistory} checkoutId={checkoutId} apiBase={apiBase} onRetry={changes.refresh} /> : (
              <RepositoryChangesView key={`${apiBase}:${checkoutId}`}
                busy={switching || changes.mutating || changes.pushing}
                onStage={changes.stage} onUnstage={changes.unstage} onCommit={changes.commit}
                message={changes.commitMessage} onMessageChange={changes.setCommitMessage}
                tree={changes.tree}
                loading={changes.loading}
                error={changes.error}
                selectedPath={changes.selectedPath}
                onSelect={path => {
                  const file = changes.tree?.files.find(item => item.path === path);
                  if (file) selectChangedFile(file);
                }}
                onRetry={changes.refresh}
                connectedReview={<RepositoryChangeGraph checkoutId={checkoutId} apiBase={apiBase}
                  visible={visible && repositoryShown} revision={changes.revision}
                  onPatch={selectChangedFile} onSource={(path, line) => fileTabs?.openFile({ path, line }, checkoutId)} />}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="repository-summary-scroll">
          <div className="repository-state">
            <span className="repository-state-mark">＋</span>
            <strong>No repository attached</strong>
            <p>Choose a repository above to get started.</p>
          </div>
        </div>
      )}
    </RepositorySidebar>
  );
}
