import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { RecoveryExportScreen } from './RecoveryExportScreen';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) => (
      <div {...props}>{children}</div>
    ),
    section: ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) => (
      <section {...props}>{children}</section>
    ),
    form: ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) => (
      <form {...props}>{children}</form>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const mockGenerateRecoveryShares = vi
  .fn()
  .mockReturnValue([
    new Uint8Array([1, 2, 3, 4, 5]),
    new Uint8Array([2, 3, 4, 5, 6]),
    new Uint8Array([3, 4, 5, 6, 7]),
  ]);

const mockEncryptRecoveryShare = vi.fn().mockResolvedValue({
  schemeVersion: 1,
  shareIndex: 1,
  totalShares: 3,
  threshold: 2,
  contactLabel: 'Test',
  envelope: {
    v: 1,
    kem: 'ml-kem-768',
    cipher: 'aes-256-gcm',
    kdf: 'hkdf-sha256',
    kemCiphertext: 'abc',
    iv: 'def',
    ciphertext: 'ghi',
    info: 'test',
  },
  checksum: 'aabbccdd',
  createdAt: Date.now(),
});

const mockShareToQrString = vi.fn().mockReturnValue('deadbeef');
const mockShareToFileBlob = vi.fn().mockReturnValue(new Blob(['test']));
const mockGenerateMlKemKeypair = vi.fn().mockReturnValue({
  publicKey: new Uint8Array(1184),
  secretKey: new Uint8Array(2400),
});

vi.mock('@keymesh/sdk', () => ({
  generateRecoveryShares: (...args: unknown[]) => mockGenerateRecoveryShares(...args),
  encryptRecoveryShare: (...args: unknown[]) => mockEncryptRecoveryShare(...args),
  shareToQrString: (...args: unknown[]) => mockShareToQrString(...args),
  shareToFileBlob: (...args: unknown[]) => mockShareToFileBlob(...args),
  generateMlKemKeypair: (...args: unknown[]) => mockGenerateMlKemKeypair(...args),
}));

const mockIdentity = {
  solanaPubkey: 'test123',
  label: 'Me',
  pqPublicKey: 'pub',
  pqSecretKey: 'aabbccdd',
  joinedAt: Date.now(),
};

const mockOnDone = vi.fn();

describe('RecoveryExportScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders export configuration form', () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);
    expect(screen.getByText(/backup & recovery/i)).toBeInTheDocument();
    expect(screen.getByText(/export encrypted recovery shares/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /back to dashboard/i })).toBeInTheDocument();
  });

  it('has threshold and total shares inputs', () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);
    expect(screen.getByText(/total shares/i)).toBeInTheDocument();
    expect(screen.getByText(/threshold/i)).toBeInTheDocument();
  });

  it('shows generate button', () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);
    expect(screen.getByRole('button', { name: /generate.*encrypted shares/i })).toBeInTheDocument();
  });

  it('allows adding contacts', () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);
    const addBtn = screen.getByRole('button', { name: /add contact/i });
    fireEvent.click(addBtn);
    expect(screen.getAllByPlaceholderText(/label/i)).toHaveLength(3);
  });

  it('generates shares and shows export options', async () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);

    const genBtn = screen.getByRole('button', { name: /generate.*encrypted shares/i });
    fireEvent.click(genBtn);

    await waitFor(() => {
      expect(mockGenerateRecoveryShares).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(screen.getByText(/recovery shares generated/i)).toBeInTheDocument();
    });
  });

  it('calls onDone when back button clicked', () => {
    render(<RecoveryExportScreen identity={mockIdentity} onDone={mockOnDone} />);
    fireEvent.click(screen.getByRole('button', { name: /back to dashboard/i }));
    expect(mockOnDone).toHaveBeenCalledTimes(1);
  });
});
