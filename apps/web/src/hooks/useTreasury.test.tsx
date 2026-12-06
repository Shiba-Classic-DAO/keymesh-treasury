import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { SecureStorage, type MultisigProvider } from '@keymesh/sdk';
import { useTreasury } from './useTreasury';

vi.mock('@solana/web3.js', () => ({
  Connection: vi.fn(function () {
    return {
      getBalance: vi.fn().mockResolvedValue(0),
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: 'test-blockhash' }),
      sendRawTransaction: vi.fn().mockResolvedValue('tx-sig'),
      confirmTransaction: vi.fn().mockResolvedValue({ value: { err: null } }),
      getAccountInfo: vi.fn().mockResolvedValue(null),
      getSignaturesForAddress: vi.fn().mockResolvedValue([]),
      sendTransaction: vi.fn().mockResolvedValue('tx-sig'),
      getMinimumBalanceForRentExemption: vi.fn().mockResolvedValue(100),
      onAccountChange: vi.fn().mockReturnValue(42),
      removeAccountChangeListener: vi.fn().mockResolvedValue(undefined),
    };
  }),
  PublicKey: vi.fn(function (key: string) {
    return {
      toBase58: () => key,
      toBytes: () => new Uint8Array(32),
      equals: (other: { toBase58: () => string }) => other.toBase58() === key,
    };
  }),
  Transaction: vi.fn(function () {
    return {
      add: vi.fn().mockReturnThis(),
      serializeMessage: vi.fn().mockReturnValue(new Uint8Array([1, 2, 3])),
      serialize: vi.fn().mockReturnValue(new Uint8Array([1, 2, 3])),
    };
  }),
  TransactionInstruction: vi.fn(),
  SystemProgram: {
    transfer: vi.fn().mockReturnValue({}),
  },
  LAMPORTS_PER_SOL: 1_000_000_000,
  VersionedTransaction: vi.fn(),
  Keypair: {
    generate: vi.fn().mockReturnValue({
      publicKey: {
        toBase58: () => 'mock-solana-address',
        equals: (other: { toBase58: () => string }) => other.toBase58() === 'mock-solana-address',
      },
      secretKey: new Uint8Array(32),
    }),
    fromSecretKey: vi.fn().mockReturnValue({
      publicKey: {
        toBase58: () => 'mock-solana-address',
        equals: (other: { toBase58: () => string }) => other.toBase58() === 'mock-solana-address',
      },
      secretKey: new Uint8Array(32),
    }),
  },
}));

describe('useTreasury', () => {
  let mockGet: ReturnType<typeof vi.fn>;
  let mockPut: ReturnType<typeof vi.fn>;
  let mockDelete: ReturnType<typeof vi.fn>;
  let mockStorage: SecureStorage;

  // @solana/web3.js is mocked in this file; the secret key only has to decode.
  const mockWallet = {
    multisigAddress: 'multisig123',
    createKey: 'createKey123',
    vaultIndex: 0,
    solanaAddress: 'solana123',
    programId: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf',
    network: 'solana-devnet' as const,
    createdAt: Date.now(),
    syncAccountPubkey: 'mock-solana-address',
    // base58 of 64 bytes of 0x07, not a real key
    syncAccountSecretKey:
      '99eUso3aSbE9tqGSTXzo3TLfKb9RkMTURrHKQ1K7Zh3BbeqPevr5E1iCbpTjqHuTFLtfxTTD5ekfVuZFzQyEQf8',
  };

  const mockFounder = {
    solanaPubkey: 'founder123',
    label: 'Founder',
    joinedAt: Date.now(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGet = vi.fn();
    mockPut = vi.fn().mockResolvedValue(undefined);
    mockDelete = vi.fn().mockResolvedValue(undefined);
    mockStorage = {
      get: mockGet,
      put: mockPut,
      delete: mockDelete,
    } as unknown as SecureStorage;
  });

  it('starts loading then loads treasury from storage', async () => {
    const treasury = {
      wallet: mockWallet,
      members: [mockFounder],
      threshold: 2,
      epoch: 0,
      proposals: {},
      updatedAt: Date.now(),
      syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
    };
    mockGet.mockResolvedValue(treasury);

    const { result } = renderHook(() => useTreasury(mockStorage));

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.treasuryState).toEqual(treasury);
  });

  it('remains null when storage has no treasury', async () => {
    mockGet.mockResolvedValue(null);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.treasuryState).toBeNull();
  });

  it('creates treasury and persists it', async () => {
    mockGet.mockResolvedValue(null);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.createTreasury(mockWallet, mockFounder, 2);
    });

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.current.treasuryState).not.toBeNull();
    expect(result.current.treasuryState?.members).toHaveLength(1);
    expect(result.current.treasuryState?.threshold).toBe(2);
    expect(result.current.treasuryState?.wallet.solanaAddress).toBe('solana123');
  });

  it('resets treasury and clears storage', async () => {
    const treasury = {
      wallet: mockWallet,
      members: [mockFounder],
      threshold: 2,
      epoch: 0,
      proposals: {},
      updatedAt: Date.now(),
      syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
    };
    mockGet.mockResolvedValue(treasury);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.resetTreasury();
    });

    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(result.current.treasuryState).toBeNull();
  });

  it('creates a proposal and persists it', async () => {
    const treasury = {
      wallet: mockWallet,
      members: [mockFounder],
      threshold: 1,
      epoch: 0,
      proposals: {},
      updatedAt: Date.now(),
      syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
    };
    mockGet.mockResolvedValue(treasury);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const multisig = {
      readConfig: vi.fn().mockResolvedValue({
        members: ['founder123', 'm2', 'm3'],
        voters: ['founder123', 'm2', 'm3'],
        threshold: 2,
        transactionIndex: 4n,
      }),
      proposeTransfer: vi.fn().mockResolvedValue({
        transactionIndex: 5n,
        instructionHash: new Uint8Array(32).fill(1),
        signature: 'propose-sig',
      }),
      signerAddress: () => 'founder123',
    } as unknown as MultisigProvider;

    await act(async () => {
      await result.current.createProposal(
        multisig,
        'Recipient1111111111111111111111111111111111',
        1.5,
      );
    });

    expect(multisig.proposeTransfer).toHaveBeenCalledWith(
      'Recipient1111111111111111111111111111111111',
      1_500_000_000n,
    );
    expect(mockPut).toHaveBeenCalledTimes(1);
    const proposals = Object.values(result.current.treasuryState?.proposals ?? {});
    expect(proposals).toHaveLength(1);
    // threshold and member count come from the chain, not the local state
    expect(proposals[0]!.proposal.threshold).toBe(2);
    expect(proposals[0]!.proposal.totalMembers).toBe(3);
    expect(proposals[0]!.proposal.transactionIndex).toBe('5');
    expect(proposals[0]!.proposal.instructionHash).toBe('01'.repeat(32));
  });

  it('approves a pending proposal and flips to ready at threshold', async () => {
    const proposalId = 'prop-1';
    const proposal = {
      proposalId,
      treasuryAddress: mockWallet.solanaAddress,
      multisigAddress: mockWallet.multisigAddress,
      transactionIndex: '1',
      instructionHash: '00'.repeat(32),
      description: 'Test',
      threshold: 1,
      totalMembers: 1,
      proposedBy: mockFounder.solanaPubkey,
      proposedAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
    };
    const treasury = {
      wallet: mockWallet,
      members: [mockFounder],
      threshold: 1,
      epoch: 0,
      proposals: {
        [proposalId]: {
          proposal,
          approvals: [],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
      updatedAt: Date.now(),
      syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
    };
    mockGet.mockResolvedValue(treasury);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.approveProposal(proposalId, {
        memberPubkey: mockFounder.solanaPubkey,
        signature: 'sig',
        signedAt: Date.now(),
      });
    });

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.current.treasuryState?.proposals[proposalId].status).toBe('ready');
    expect(result.current.treasuryState?.proposals[proposalId].approvals).toHaveLength(1);
  });

  it('submits a ready proposal and marks it submitted', async () => {
    const proposalId = 'prop-1';
    const proposal = {
      proposalId,
      treasuryAddress: mockWallet.solanaAddress,
      multisigAddress: mockWallet.multisigAddress,
      transactionIndex: '1',
      instructionHash: '00'.repeat(32),
      description: 'Test',
      threshold: 1,
      totalMembers: 1,
      proposedBy: mockFounder.solanaPubkey,
      proposedAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
    };
    const treasury = {
      wallet: mockWallet,
      members: [mockFounder],
      threshold: 1,
      epoch: 0,
      proposals: {
        [proposalId]: {
          proposal,
          approvals: [
            { memberPubkey: mockFounder.solanaPubkey, signature: 'sig', signedAt: Date.now() },
          ],
          status: 'ready' as const,
          lastUpdated: Date.now(),
        },
      },
      updatedAt: Date.now(),
      syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
    };
    mockGet.mockResolvedValue(treasury);

    const { result } = renderHook(() => useTreasury(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.submitProposal(proposalId, 'tx-sig-123');
    });

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.current.treasuryState?.proposals[proposalId].status).toBe('submitted');
    expect(result.current.treasuryState?.proposals[proposalId].signature).toBe('tx-sig-123');
  });

  it('handles storage=null gracefully', async () => {
    const { result } = renderHook(() => useTreasury(null));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.treasuryState).toBeNull();
  });
});
