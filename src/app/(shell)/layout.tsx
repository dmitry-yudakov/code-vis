import { AppShell } from '@/features/shell/AppShell';
import { DeviceAccessGate } from '@/features/devices/DeviceAccess';
import { WorkspaceLoading } from '@/features/shell/WorkspaceLoading';
import { Suspense } from 'react';

export default function ShellLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <DeviceAccessGate>
    <Suspense fallback={<main className="device-access-screen"><WorkspaceLoading /></main>}>
      <AppShell>{children}</AppShell>
    </Suspense>
  </DeviceAccessGate>;
}
