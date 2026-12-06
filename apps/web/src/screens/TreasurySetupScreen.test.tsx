import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TreasurySetupScreen } from './TreasurySetupScreen';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: { children: React.ReactNode }) => (
      <div {...props}>{children}</div>
    ),
  },
}));

const mockCreateTreasury = vi.fn().mockResolvedValue(undefined);
const mockSignerAddress = vi.fn(() => 'founder123');
const mockCreateMultisig = vi.fn().mockResolvedValue({
  multisigAddress: 'multisig123',
  createKey: 'createKey123',
  vaultAddress: 'vault123',
  programId: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf',
  signature: 'create-sig',
});

vi.mock('../hooks/useMultisig', () => ({
  useMultisig: () => ({
    createMultisig: mockCreateMultisig,
    signerAddress: () => mockSignerAddress(),
  }),
}));
const mockOnComplete = vi.fn().mockResolvedValue(undefined);
const mockOnReset = vi.fn().mockResolvedValue(undefined);

vi.mock('../hooks/useSecureStorage', () => ({
  useSecureStorage: () => ({
    storage: {} as unknown,
    isReady: true,
    init: vi.fn(),
  }),
}));

vi.mock('../hooks/useTreasury', () => ({
  useTreasury: () => ({
    createTreasury: mockCreateTreasury,
  }),
}));

describe('TreasurySetupScreen', () => {
  const identity = {
    solanaPubkey: 'founder123',
    label: 'Me',
    pqPublicKey: 'deadbeef',
    pqSecretKey: 'secret',
    joinedAt: Date.now(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders treasury setup form', () => {
    render(
      <TreasurySetupScreen identity={identity} onComplete={mockOnComplete} onReset={mockOnReset} />,
    );
    expect(screen.getByLabelText(/approvals needed/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/invite members/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create treasury wallet/i })).toBeInTheDocument();
  });

  it('submits form with default values', async () => {
    render(
      <TreasurySetupScreen identity={identity} onComplete={mockOnComplete} onReset={mockOnReset} />,
    );

    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    expect(form).toBeTruthy();
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(mockCreateTreasury).toHaveBeenCalledTimes(1);
    });

    expect(mockCreateMultisig).toHaveBeenCalledWith({
      members: ['founder123'],
      threshold: 1,
      timeLockSeconds: 86400,
    });
    // the treasury address is the Squads vault PDA
    expect(mockCreateTreasury.mock.calls[0]![0].solanaAddress).toBe('vault123');
    expect(mockOnComplete).toHaveBeenCalledTimes(1);
  });

  it('invites members when pubkeys provided', async () => {
    render(
      <TreasurySetupScreen identity={identity} onComplete={mockOnComplete} onReset={mockOnReset} />,
    );

    const textarea = screen.getByLabelText(/invite members/i);
    fireEvent.change(textarea, {
      target: { value: 'pubkey1, pubkey2' },
    });

    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(mockCreateTreasury).toHaveBeenCalledTimes(1);
    });

    expect(mockCreateMultisig).toHaveBeenCalledWith({
      members: ['founder123', 'pubkey1', 'pubkey2'],
      threshold: 1,
      timeLockSeconds: 86400,
    });
    expect(mockCreateTreasury.mock.calls[0]![3]).toHaveLength(2);
  });

  it('creates without a time lock when None is chosen and warns about it', async () => {
    render(
      <TreasurySetupScreen identity={identity} onComplete={mockOnComplete} onReset={mockOnReset} />,
    );

    expect(screen.queryByText(/without a time lock/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/time lock before execution/i), {
      target: { value: '0' },
    });
    expect(screen.getByText(/without a time lock/i)).toBeInTheDocument();

    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(mockCreateTreasury).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateMultisig).toHaveBeenCalledWith({
      members: ['founder123'],
      threshold: 1,
      timeLockSeconds: 0,
    });
  });

  it('calls onReset when reset link clicked', async () => {
    render(
      <TreasurySetupScreen identity={identity} onComplete={mockOnComplete} onReset={mockOnReset} />,
    );

    const resetBtn = screen.getByRole('button', { name: /reset identity/i });
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(mockOnReset).toHaveBeenCalledTimes(1);
    });
  });
});

describe('TreasurySetupScreen threshold check', () => {
  it('refuses a threshold above the member count before touching the chain', async () => {
    vi.clearAllMocks();
    render(
      <TreasurySetupScreen
        identity={{
          solanaPubkey: 'founder123',
          label: 'Me',
          pqPublicKey: 'aa',
          pqSecretKey: 'bb',
          joinedAt: 1,
        }}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
    );
    fireEvent.change(screen.getByLabelText(/approvals needed/i), { target: { value: '2' } });
    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    if (form) fireEvent.submit(form);

    await waitFor(() => {
      expect(screen.getByText(/needs at least 2 members/i)).toBeInTheDocument();
    });
    expect(mockCreateMultisig).not.toHaveBeenCalled();
    expect(mockCreateTreasury).not.toHaveBeenCalled();
  });
});

describe('TreasurySetupScreen wallet check', () => {
  it('refuses when the connected wallet is not the identity wallet', async () => {
    vi.clearAllMocks();
    mockSignerAddress.mockReturnValueOnce('someoneElse');
    render(
      <TreasurySetupScreen
        identity={{
          solanaPubkey: 'founder123',
          label: 'Me',
          pqPublicKey: 'aa',
          pqSecretKey: 'bb',
          joinedAt: 1,
        }}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
    );
    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    if (form) fireEvent.submit(form);
    await waitFor(() => {
      expect(screen.getByText(/not the wallet of this identity/i)).toBeInTheDocument();
    });
    expect(mockCreateMultisig).not.toHaveBeenCalled();
  });
});
