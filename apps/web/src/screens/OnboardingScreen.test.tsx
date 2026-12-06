import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OnboardingScreen } from './OnboardingScreen';

// Mock motion/react to avoid animation issues in tests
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

// Mock Solana wallet adapter
const mockPublicKey: { toBase58: () => string } | null = null;

vi.mock('@solana/wallet-adapter-react', () => ({
  useWallet: () => ({
    publicKey: mockPublicKey,
    connected: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
    select: vi.fn(),
    wallets: [],
    wallet: null,
    signTransaction: vi.fn(),
    signAllTransactions: vi.fn(),
    signMessage: vi.fn(),
    sendTransaction: vi.fn(),
  }),
}));

vi.mock('@solana/wallet-adapter-react-ui', () => ({
  WalletMultiButton: () => <button type="button">Connect Wallet</button>,
}));

// Mock hooks used by OnboardingScreen
const mockInit = vi.fn().mockResolvedValue(undefined);
const mockCreateIdentity = vi.fn().mockResolvedValue(undefined);
const mockOnComplete = vi.fn();
const mockOnRestore = vi.fn();

vi.mock('../hooks/useSecureStorage', () => ({
  useSecureStorage: () => ({
    storage: {} as unknown,
    isReady: false,
    hasVault: false,
    init: mockInit,
    unlock: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../hooks/useMemberIdentity', () => ({
  useMemberIdentity: () => ({
    identity: null,
    isLoading: false,
    createIdentity: mockCreateIdentity,
    resetIdentity: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe('OnboardingScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders passphrase step initially', () => {
    render(<OnboardingScreen onComplete={mockOnComplete} onRestore={mockOnRestore} />);
    expect(screen.getByText(/set your vault passphrase/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /initialize secure storage/i })).toBeInTheDocument();
  });

  it('advances to wallet connect step after passphrase submit', async () => {
    render(<OnboardingScreen onComplete={mockOnComplete} onRestore={mockOnRestore} />);

    const input = screen.getByPlaceholderText(/minimum 12 characters/i);
    fireEvent.change(input, { target: { value: 'my-secret-passphrase' } });

    const form = screen.getByRole('button', { name: /initialize secure storage/i }).closest('form');
    expect(form).toBeTruthy();
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(screen.getByText(/connect your solana wallet/i)).toBeInTheDocument();
    });
  });

  it('shows wallet connect button in step 2', async () => {
    render(<OnboardingScreen onComplete={mockOnComplete} onRestore={mockOnRestore} />);

    const input = screen.getByPlaceholderText(/minimum 12 characters/i);
    fireEvent.change(input, { target: { value: 'my-secret-passphrase' } });

    const form = screen.getByRole('button', { name: /initialize secure storage/i }).closest('form');
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /connect wallet/i })).toBeInTheDocument();
    });
  });
});
