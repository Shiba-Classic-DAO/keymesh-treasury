import { useState, useCallback, useEffect, useRef } from 'react';
import {
  SecureStorage,
  createInitialTreasuryState,
  addMember,
  addProposal,
  recordApproval,
  markSubmitted,
  SolanaChainAdapter,
  solToLamports,
  SolanaStateSync,
  type TreasuryState,
  type TreasuryWalletDescriptor,
  type Member,
  type TransactionProposal,
  type ApprovalRecord,
  type SyncStatus,
} from '@keymesh/sdk';

const STORAGE_DOMAIN = 'treasury';
const STORAGE_KEY = 'state';

export function useTreasury(storage: SecureStorage | null, signerPqSecretKey?: string, signerPqPublicKey?: string) {
  const [treasuryState, setTreasuryState] = useState<TreasuryState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const syncRef = useRef<SolanaStateSync | null>(null);

  const load = useCallback(async () => {
    if (!storage) {
      setTreasuryState(null);
      setIsLoading(false);
      return;
    }
    const found = await storage.get<TreasuryState>(STORAGE_DOMAIN, STORAGE_KEY);
    setTreasuryState(found ?? null);
    setIsLoading(false);
  }, [storage]);

  useEffect(() => {
    load();
  }, [load]);

  // Setup or teardown SolanaStateSync whenever treasuryState changes
  useEffect(() => {
    if (!treasuryState) {
      if (syncRef.current) {
        syncRef.current.unsubscribe();
        syncRef.current = null;
      }
      setSyncStatus('idle');
      return;
    }

    const { wallet } = treasuryState;
    if (!wallet.syncAccountPubkey || !wallet.syncAccountSecretKey) return;

    const sync = new SolanaStateSync({
      rpcUrl: 'https://api.devnet.solana.com',
      syncAccountPubkey: wallet.syncAccountPubkey,
      syncAccountSecretKey: wallet.syncAccountSecretKey,
      syncKey: treasuryState.syncKey,
    });
    syncRef.current = sync;

    sync.subscribe((remoteState) => {
      setTreasuryState(remoteState);
      if (storage) {
        void storage.put(STORAGE_DOMAIN, STORAGE_KEY, remoteState);
      }
    });

    // initial status reflector
    const iv = setInterval(() => setSyncStatus(sync.status()), 500);
    return () => {
      clearInterval(iv);
      sync.unsubscribe();
    };
  }, [treasuryState?.wallet.syncAccountPubkey, treasuryState?.wallet.syncAccountSecretKey, storage]);

  const publishIfReady = useCallback(
    async (state: TreasuryState) => {
      if (!syncRef.current) return;
      if (!signerPqSecretKey || !signerPqPublicKey) return;
      try {
        await syncRef.current.publish(
          state,
          new Uint8Array(signerPqSecretKey.split(',').map(Number)),
          new Uint8Array(signerPqPublicKey.split(',').map(Number)),
        );
      } catch {
        // offline or RPC error — local state is already saved
      }
    },
    [signerPqSecretKey, signerPqPublicKey],
  );

  const createTreasury = useCallback(
    async (wallet: TreasuryWalletDescriptor, founder: Member, threshold: number) => {
      if (!storage) throw new Error('Storage not initialized');
      const state = createInitialTreasuryState(wallet, founder, threshold);
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, state);
      setTreasuryState(state);
      await publishIfReady(state);
      return state;
    },
    [storage, publishIfReady],
  );

  const addMemberToTreasury = useCallback(
    async (member: Member) => {
      if (!storage) throw new Error('Storage not initialized');
      if (!treasuryState) throw new Error('No treasury exists');
      const next = addMember(treasuryState, member);
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, next);
      setTreasuryState(next);
      await publishIfReady(next);
      return next;
    },
    [storage, treasuryState, publishIfReady],
  );

  const createProposalAction = useCallback(
    async (to: string, amountSol: number) => {
      if (!storage) throw new Error('Storage not initialized');
      if (!treasuryState) throw new Error('No treasury exists');
      const adapter = new SolanaChainAdapter('solana-devnet', treasuryState.wallet.solanaAddress);
      const unsignedTx = await adapter.buildTransfer(to, solToLamports(amountSol));
      const unsignedTxBase64 = btoa(Array.from(unsignedTx, (b) => String.fromCharCode(b)).join(''));
      const proposal: TransactionProposal = {
        proposalId: crypto.randomUUID(),
        treasuryAddress: treasuryState.wallet.solanaAddress,
        unsignedTxBase64,
        description: `Transfer ${amountSol} SOL to ${to.slice(0, 16)}…`,
        threshold: treasuryState.threshold,
        totalMembers: treasuryState.members.length,
        proposedBy: treasuryState.members[0]?.solanaPubkey ?? '',
        proposedAt: Date.now(),
        expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      };
      const next = addProposal(treasuryState, proposal);
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, next);
      setTreasuryState(next);
      await publishIfReady(next);
      return next;
    },
    [storage, treasuryState, publishIfReady],
  );

  const approveProposal = useCallback(
    async (proposalId: string, approval: ApprovalRecord) => {
      if (!storage) throw new Error('Storage not initialized');
      if (!treasuryState) throw new Error('No treasury exists');
      const next = recordApproval(treasuryState, proposalId, approval);
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, next);
      setTreasuryState(next);
      await publishIfReady(next);
      return next;
    },
    [storage, treasuryState, publishIfReady],
  );

  const submitProposal = useCallback(
    async (proposalId: string, signature: string) => {
      if (!storage) throw new Error('Storage not initialized');
      if (!treasuryState) throw new Error('No treasury exists');
      const next = markSubmitted(treasuryState, proposalId, signature);
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, next);
      setTreasuryState(next);
      await publishIfReady(next);
      return next;
    },
    [storage, treasuryState, publishIfReady],
  );

  const resetTreasury = useCallback(async () => {
    if (!storage) throw new Error('Storage not initialized');
    await storage.delete(STORAGE_DOMAIN, STORAGE_KEY);
    setTreasuryState(null);
  }, [storage]);

  return {
    treasuryState,
    isLoading,
    syncStatus,
    createTreasury,
    addMemberToTreasury,
    createProposal: createProposalAction,
    approveProposal,
    submitProposal,
    resetTreasury,
    refresh: load,
  };
}
