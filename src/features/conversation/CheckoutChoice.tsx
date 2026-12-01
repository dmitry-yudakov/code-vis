
import NativeSelect from '@mui/material/NativeSelect';
import { WORKTREE_BASELINE, worktreeChoice } from './worktreeChoice';

export function CheckoutChoice({ value, choice, disabled, onChange }: {
  value: 'current' | 'worktree'; choice: ReturnType<typeof worktreeChoice>; disabled?: boolean;
  onChange(value: 'current' | 'worktree'): void;
}) {
  return <>
    <label>
      <span>Checkout</span>
      <NativeSelect inputProps={{ 'aria-label': "Session checkout" }} value={value} disabled={disabled}
        onChange={(event) => onChange(event.target.value as 'current' | 'worktree')}>
        <option value="current">Use current checkout</option>
        <option value="worktree" disabled={!choice.available}>Create a worktree</option>
      </NativeSelect>
    </label>
    {choice.source && <p>Source: {choice.source.name}{choice.source.worktreeCreation?.branch ? ` · ${choice.source.worktreeCreation.branch}` : ''}</p>}
    {value === 'worktree' && <p>{WORKTREE_BASELINE}</p>}
    {choice.reason && <p role="status">{choice.reason}</p>}
    {choice.source?.worktree && value === 'current' && <p>This conversation will share the selected worktree. Use an ordinary source and Create a worktree for independent work.</p>}
  </>;
}
