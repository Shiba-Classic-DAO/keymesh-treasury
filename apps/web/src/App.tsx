import { useState } from 'react';
import { TreasuryProvider } from './contexts/TreasuryContext';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { TreasurySetupScreen } from './screens/TreasurySetupScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { RecoveryExportScreen } from './screens/RecoveryExportScreen';
import { RecoveryImportScreen } from './screens/RecoveryImportScreen';
import { useSecureStorage } from './hooks/useSecureStorage';
import { useMemberIdentity } from './hooks/useMemberIdentity';
import { useTreasury } from './hooks/useTreasury';
import { DevnetBanner } from './DevnetBanner';

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950">
      <div className="font-mono text-[10px] uppercase tracking-widest text-ink-500">Loading…</div>
    </div>
  );
}

function AppContent() {
  const { storage } = useSecureStorage();
  const {
    identity,
    isLoading: memberLoading,
    refresh: refreshMember,
    resetIdentity,
  } = useMemberIdentity(storage);
  const {
    treasuryState,
    isLoading: treasuryLoading,
    syncStatus,
    refresh: refreshTreasury,
    createProposal,
    approveProposal,
    submitProposal,
  } = useTreasury(storage, identity?.pqSecretKey, identity?.pqPublicKey);

  const [screen, setScreen] = useState<'main' | 'export' | 'import'>('main');

  if (memberLoading || treasuryLoading) {
    return <LoadingScreen />;
  }

  if (screen === 'import') {
    return (
      <RecoveryImportScreen
        onRestore={async (restoredIdentity) => {
          if (!storage) throw new Error('Storage not initialized');
          await storage.put('member', 'identity', restoredIdentity);
          await refreshMember();
          setScreen('main');
        }}
        onCancel={() => setScreen('main')}
      />
    );
  }

  if (!identity) {
    return <OnboardingScreen onComplete={refreshMember} onRestore={() => setScreen('import')} />;
  }

  if (screen === 'export') {
    return <RecoveryExportScreen identity={identity} onDone={() => setScreen('main')} />;
  }

  if (!treasuryState) {
    return (
      <TreasurySetupScreen
        identity={identity}
        onComplete={async () => {
          await refreshTreasury();
        }}
        onReset={resetIdentity}
      />
    );
  }

  return (
    <DashboardScreen
      treasuryState={treasuryState}
      identity={identity}
      syncStatus={syncStatus}
      onRefresh={refreshTreasury}
      createProposal={createProposal}
      approveProposal={approveProposal}
      submitProposal={submitProposal}
      onExport={() => setScreen('export')}
    />
  );
}

function App() {
  return (
    <TreasuryProvider>
      <DevnetBanner />
      <AppContent />
    </TreasuryProvider>
  );
}

export default App;
