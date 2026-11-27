export function WorkspaceLoading({ title }: { title?: string }) {
  return <div className="workspace-loading" role="status">
    <span className="workspace-loading-dots" aria-hidden="true"><span /><span /><span /></span>
    {title && <strong>{title}</strong>}
    <p>{title ? 'Loading recent messages…' : 'Opening workspace…'}</p>
  </div>;
}
