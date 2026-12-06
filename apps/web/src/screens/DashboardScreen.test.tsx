import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DashboardScreen } from './DashboardScreen';

vi.mock('@keymesh/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@keymesh/sdk')>();
  return {
    ...actual,
    approveWithAttestation: (...args: unknown[]) => mockApproveWithAttestation(...args),
  };
});

const mockApproveWithAttestation = vi.fn().mockResolvedValue({
  memberPubkey: 'founder123',
  signature: 'approve-sig',
  signedAt: 1,
  pqSignature: 'aabb',
});
const mockMultisig = {
  execute: vi.fn().mockResolvedValue('execute-sig'),
};

vi.mock('../hooks/useMultisig', () => ({
  useMultisig: () => mockMultisig,
}));

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: { children: React.ReactNode }) => (
      <div {...props}>{children}</div>
    ),
    form: ({ children, ...props }: { children: React.ReactNode }) => (
      <form {...props}>{children}</form>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const mockSignMessage = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));

vi.mock('@solana/wallet-adapter-react', () => ({
  useWallet: () => ({
    publicKey: { toBase58: () => 'founder123' },
    connected: true,
    signMessage: mockSignMessage,
    connect: vi.fn(),
    disconnect: vi.fn(),
    select: vi.fn(),
    wallets: [],
    wallet: null,
    signTransaction: vi.fn(),
    signAllTransactions: vi.fn(),
    sendTransaction: vi.fn(),
  }),
}));

const mockCreateProposal = vi.fn().mockResolvedValue(undefined);
const mockApproveProposal = vi.fn().mockResolvedValue(undefined);
const mockSubmitProposal = vi.fn().mockResolvedValue(undefined);
const mockOnRefresh = vi.fn().mockResolvedValue(undefined);
const mockOnExport = vi.fn();

const mockIdentity = {
  solanaPubkey: 'founder123',
  label: 'Me',
  pqPublicKey: 'deadbeef',
  pqSecretKey: 'secret',
  joinedAt: Date.now(),
};

const mockTreasuryState = {
  wallet: {
    multisigAddress: 'multisig123',
    createKey: 'createKey123',
    vaultIndex: 0,
    solanaAddress: 'treasurySolana123',
    programId: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf',
    network: 'solana-devnet' as const,
    createdAt: Date.now(),
    syncAccountPubkey: 'syncAccount123',
    syncAccountSecretKey: 'not-used-in-this-test',
  },
  members: [{ solanaPubkey: 'founder123', label: 'Me', joinedAt: Date.now() }],
  threshold: 1,
  epoch: 0,
  proposals: {},
  updatedAt: Date.now(),
  syncKey: 'aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb',
};

describe('DashboardScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders treasury stats', () => {
    render(
      <DashboardScreen
        treasuryState={mockTreasuryState}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );
    expect(screen.getByText(/dao treasury dashboard/i)).toBeInTheDocument();
    expect(screen.getByText(/1 of 1/i)).toBeInTheDocument();
    expect(screen.getByText(/0 active/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new proposal/i })).toBeInTheDocument();
  });

  it('opens and submits new proposal form', async () => {
    render(
      <DashboardScreen
        treasuryState={mockTreasuryState}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /new proposal/i }));

    const recipientInput = screen.getByPlaceholderText(/solana address…/i);
    const amountInput = screen.getByPlaceholderText(/0\.0/i);

    fireEvent.change(recipientInput, {
      target: { value: 'Recipient1234567890123456789012345678' },
    });
    fireEvent.change(amountInput, { target: { value: '1.5' } });

    const form = screen.getByRole('button', { name: /create proposal/i }).closest('form');
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(mockCreateProposal).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateProposal).toHaveBeenCalledWith(
      mockMultisig,
      'Recipient1234567890123456789012345678',
      1.5,
    );
    expect(mockOnRefresh).not.toHaveBeenCalled();
  });

  it('shows proposal list and detail', () => {
    const stateWithProposal = {
      ...mockTreasuryState,
      proposals: {
        'prop-1': {
          proposal: {
            proposalId: 'prop-1',
            treasuryAddress: 'treasurySolana123',
            multisigAddress: 'multisig123',
            transactionIndex: '3',
            instructionHash: 'ab'.repeat(32),
            description: 'Transfer 1 SOL to Alice',
            threshold: 1,
            totalMembers: 1,
            proposedBy: 'founder123',
            proposedAt: Date.now(),
            expiresAt: Date.now() + 86_400_000,
          },
          approvals: [],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    render(
      <DashboardScreen
        treasuryState={stateWithProposal}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );

    expect(screen.getByText(/transfer 1 sol to alice/i)).toBeInTheDocument();
    expect(screen.getByText(/pending/i)).toBeInTheDocument();

    fireEvent.click(screen.getByText(/transfer 1 sol to alice/i));

    expect(screen.getByText(/treasurySolana123/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
  });

  it('approves a pending proposal', async () => {
    const stateWithProposal = {
      ...mockTreasuryState,
      proposals: {
        'prop-1': {
          proposal: {
            proposalId: 'prop-1',
            treasuryAddress: 'treasurySolana123',
            multisigAddress: 'multisig123',
            transactionIndex: '3',
            instructionHash: 'ab'.repeat(32),
            description: 'Transfer 1 SOL to Alice',
            threshold: 1,
            totalMembers: 1,
            proposedBy: 'founder123',
            proposedAt: Date.now(),
            expiresAt: Date.now() + 86_400_000,
          },
          approvals: [],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    render(
      <DashboardScreen
        treasuryState={stateWithProposal}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );

    fireEvent.click(screen.getByText(/transfer 1 sol to alice/i));
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));

    await waitFor(() => {
      expect(mockApproveProposal).toHaveBeenCalledTimes(1);
    });
    // on-chain approval at the Squads tx index, checked against the shown hash
    expect(mockApproveWithAttestation).toHaveBeenCalledWith(
      mockMultisig,
      3n,
      expect.objectContaining({ solanaPubkey: 'founder123', pqSecretKey: 'secret' }),
      'ab'.repeat(32),
    );
    expect(mockApproveProposal).toHaveBeenCalledWith(
      'prop-1',
      expect.objectContaining({ signature: 'approve-sig' }),
    );
    expect(mockOnRefresh).toHaveBeenCalledTimes(1);
  });

  it('shows submit button for ready proposal', () => {
    const stateReady = {
      ...mockTreasuryState,
      proposals: {
        'prop-1': {
          proposal: {
            proposalId: 'prop-1',
            treasuryAddress: 'treasurySolana123',
            multisigAddress: 'multisig123',
            transactionIndex: '3',
            instructionHash: 'ab'.repeat(32),
            description: 'Transfer 1 SOL to Alice',
            threshold: 1,
            totalMembers: 1,
            proposedBy: 'founder123',
            proposedAt: Date.now(),
            expiresAt: Date.now() + 86_400_000,
          },
          approvals: [{ memberPubkey: 'founder123', signature: 'sig', signedAt: Date.now() }],
          status: 'ready' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    render(
      <DashboardScreen
        treasuryState={stateReady}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );

    fireEvent.click(screen.getByText(/transfer 1 sol to alice/i));
    expect(screen.getByRole('button', { name: /execute via squads/i })).toBeInTheDocument();
  });

  it('executes a ready proposal through the multisig provider', async () => {
    const stateReady = {
      ...mockTreasuryState,
      proposals: {
        'prop-1': {
          proposal: {
            proposalId: 'prop-1',
            treasuryAddress: 'treasurySolana123',
            multisigAddress: 'multisig123',
            transactionIndex: '3',
            instructionHash: 'ab'.repeat(32),
            description: 'Transfer 1 SOL to Alice',
            threshold: 1,
            totalMembers: 1,
            proposedBy: 'founder123',
            proposedAt: Date.now(),
            expiresAt: Date.now() + 86_400_000,
          },
          approvals: [{ memberPubkey: 'founder123', signature: 'sig', signedAt: Date.now() }],
          status: 'ready' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    render(
      <DashboardScreen
        treasuryState={stateReady}
        identity={mockIdentity}
        syncStatus="idle"
        onRefresh={mockOnRefresh}
        createProposal={mockCreateProposal}
        approveProposal={mockApproveProposal}
        submitProposal={mockSubmitProposal}
        onExport={mockOnExport}
      />,
    );

    fireEvent.click(screen.getByText(/transfer 1 sol to alice/i));
    fireEvent.click(screen.getByRole('button', { name: /execute via squads/i }));

    await waitFor(() => {
      expect(mockSubmitProposal).toHaveBeenCalledTimes(1);
    });
    expect(mockMultisig.execute).toHaveBeenCalledWith(3n);
    expect(mockSubmitProposal).toHaveBeenCalledWith('prop-1', 'execute-sig');
    expect(mockOnRefresh).toHaveBeenCalledTimes(1);
  });
});
