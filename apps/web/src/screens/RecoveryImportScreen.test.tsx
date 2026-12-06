import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { RecoveryImportScreen } from './RecoveryImportScreen';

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

const mockOnRestore = vi.fn().mockResolvedValue(undefined);
const mockOnCancel = vi.fn();

describe('RecoveryImportScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('prompt', vi.fn().mockReturnValue('test-passphrase'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders import screen with method buttons', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    expect(screen.getByRole('heading', { name: /restore identity/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upload file/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /qr \/ hex/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /paste text/i })).toBeInTheDocument();
  });

  it('shows file upload area when file method selected', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    expect(screen.getByText(/drop a recovery json file/i)).toBeInTheDocument();
  });

  it('shows qr input when qr method selected', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    fireEvent.click(screen.getByRole('button', { name: /qr \/ hex/i }));
    expect(screen.getByPlaceholderText(/paste hex-encoded recovery share/i)).toBeInTheDocument();
  });

  it('shows text input when text method selected', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    fireEvent.click(screen.getByRole('button', { name: /paste text/i }));
    expect(screen.getByPlaceholderText(/paste printable recovery string/i)).toBeInTheDocument();
  });

  it('calls onCancel when cancel clicked', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(mockOnCancel).toHaveBeenCalledTimes(1);
  });

  it('shows restore button disabled initially', () => {
    render(<RecoveryImportScreen onRestore={mockOnRestore} onCancel={mockOnCancel} />);
    const restoreBtn = screen.getByRole('button', { name: /restore identity/i });
    expect(restoreBtn).toBeDisabled();
  });
});
