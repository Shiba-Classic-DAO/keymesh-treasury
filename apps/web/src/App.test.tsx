import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import App from './App';

vi.mock('./hooks/useSecureStorage', () => ({
  useSecureStorage: () => ({
    storage: {} as unknown,
    isReady: true,
    hasVault: false,
    init: vi.fn().mockResolvedValue(undefined),
    unlock: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('./hooks/useMemberIdentity', () => ({
  useMemberIdentity: () => ({
    identity: null,
    isLoading: false,
    createIdentity: vi.fn(),
    resetIdentity: vi.fn(),
    refresh: vi.fn(),
  }),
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

vi.mock('@solana/wallet-adapter-react-ui', () => ({
  WalletMultiButton: () => <button type="button">Connect Wallet</button>,
}));

vi.mock('./hooks/useTreasury', () => ({
  useTreasury: () => ({
    treasuryState: null,
    isLoading: false,
    createTreasury: vi.fn(),
    addMemberToTreasury: vi.fn(),
    resetTreasury: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders onboarding screen when no identity exists', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/set your vault passphrase/i)).toBeInTheDocument();
    });
  });

  it('always shows that the app runs on devnet without real funds', () => {
    render(<App />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent(/devnet/i);
    expect(note).toHaveTextContent(/no real funds/i);
  });
});
