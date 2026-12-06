import React, { createContext, useContext, useState, useCallback } from 'react';
import type { TreasuryState, TreasuryWalletDescriptor } from '@keymesh/sdk';

interface TreasuryContextValue {
  treasuryState: TreasuryState | null;
  setTreasuryState: (s: TreasuryState | null) => void;
  walletDescriptor: TreasuryWalletDescriptor | null;
  setWalletDescriptor: (w: TreasuryWalletDescriptor | null) => void;
}

const TreasuryContext = createContext<TreasuryContextValue | null>(null);

export function TreasuryProvider({ children }: { children: React.ReactNode }) {
  const [treasuryState, setTreasuryState] = useState<TreasuryState | null>(null);
  const [walletDescriptor, setWalletDescriptor] = useState<TreasuryWalletDescriptor | null>(null);

  return (
    <TreasuryContext.Provider
      value={{
        treasuryState,
        setTreasuryState,
        walletDescriptor,
        setWalletDescriptor,
      }}
    >
      {children}
    </TreasuryContext.Provider>
  );
}

export function useTreasuryContext() {
  const ctx = useContext(TreasuryContext);
  if (!ctx) throw new Error('useTreasuryContext must be inside TreasuryProvider');
  return ctx;
}
