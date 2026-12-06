import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TreasurySetupScreen } from './TreasurySetupScreen';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: { children: React.ReactNode }) => <div {...props}>{children}</div>,
  },
}));

const mockCreateTreasury = vi.fn().mockResolvedValue(undefined);
const mockAddMemberToTreasury = vi.fn().mockResolvedValue(undefined);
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
    addMemberToTreasury: mockAddMemberToTreasury,
  }),
}));

vi.mock('@keymesh/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@keymesh/sdk')>();
  return {
    ...actual,
    mockMintTreasuryWallet: vi.fn().mockResolvedValue({
      pkpEthAddress: '0x1234',
      pkpTokenId: 'token-1',
      pkpPublicKey: '0xabcd',
      wrappedKeyId: 'wrap-1',
      solanaAddress: 'solanaMock123',
      network: 'datil-test',
      createdAt: Date.now(),
    }),
  };
});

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
      <TreasurySetupScreen
        identity={identity}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
    );
    expect(screen.getByLabelText(/approvals needed/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/invite members/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /create treasury wallet/i }),
    ).toBeInTheDocument();
  });

  it('submits form with default values', async () => {
    render(
      <TreasurySetupScreen
        identity={identity}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
    );

    const form = screen.getByRole('button', { name: /create treasury wallet/i }).closest('form');
    expect(form).toBeTruthy();
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(mockCreateTreasury).toHaveBeenCalledTimes(1);
    });

    expect(mockOnComplete).toHaveBeenCalledTimes(1);
  });

  it('invites members when pubkeys provided', async () => {
    render(
      <TreasurySetupScreen
        identity={identity}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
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

    expect(mockAddMemberToTreasury).toHaveBeenCalledTimes(2);
  });

  it('calls onReset when reset link clicked', async () => {
    render(
      <TreasurySetupScreen
        identity={identity}
        onComplete={mockOnComplete}
        onReset={mockOnReset}
      />,
    );

    const resetBtn = screen.getByRole('button', { name: /reset identity/i });
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(mockOnReset).toHaveBeenCalledTimes(1);
    });
  });
});
