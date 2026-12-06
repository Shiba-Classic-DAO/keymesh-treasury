import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { SecureStorage } from '@keymesh/sdk';
import { useMemberIdentity } from './useMemberIdentity';

// Re-export types for mocks
interface MockMemberIdentity {
  solanaPubkey: string;
  label: string;
  pqPublicKey?: string;
  pqSecretKey?: string;
  joinedAt: number;
}

describe('useMemberIdentity', () => {
  let mockGet: ReturnType<typeof vi.fn>;
  let mockPut: ReturnType<typeof vi.fn>;
  let mockDelete: ReturnType<typeof vi.fn>;
  let mockStorage: SecureStorage;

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

  it('starts in loading state and then loads identity from storage', async () => {
    const identity: MockMemberIdentity = {
      solanaPubkey: 'abc123',
      label: 'Me',
      pqPublicKey: 'deadbeef',
      joinedAt: Date.now(),
    };
    mockGet.mockResolvedValue(identity);

    const { result } = renderHook(() => useMemberIdentity(mockStorage));

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.identity).toEqual(identity);
  });

  it('remains null when storage has no identity', async () => {
    mockGet.mockResolvedValue(null);

    const { result } = renderHook(() => useMemberIdentity(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.identity).toBeNull();
  });

  it('creates identity and persists it', async () => {
    mockGet.mockResolvedValue(null);

    const { result } = renderHook(() => useMemberIdentity(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.createIdentity('solanaPubkey123', 'TestLabel');
    });

    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(result.current.identity).not.toBeNull();
    expect(result.current.identity?.solanaPubkey).toBe('solanaPubkey123');
    expect(result.current.identity?.label).toBe('TestLabel');
    expect(result.current.identity?.pqPublicKey).toBeDefined();
    expect(result.current.identity?.pqSecretKey).toBeDefined();
  });

  it('resets identity and clears storage', async () => {
    const identity: MockMemberIdentity = {
      solanaPubkey: 'abc',
      label: 'Me',
      pqPublicKey: 'ff',
      joinedAt: 0,
    };
    mockGet.mockResolvedValue(identity);

    const { result } = renderHook(() => useMemberIdentity(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.resetIdentity();
    });

    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(result.current.identity).toBeNull();
  });

  it('refresh reloads identity from storage', async () => {
    const identity1: MockMemberIdentity = {
      solanaPubkey: 'old',
      label: 'Old',
      joinedAt: 0,
    };
    const identity2: MockMemberIdentity = {
      solanaPubkey: 'new',
      label: 'New',
      joinedAt: 1,
    };
    mockGet.mockResolvedValueOnce(identity1).mockResolvedValueOnce(identity2);

    const { result } = renderHook(() => useMemberIdentity(mockStorage));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.identity?.solanaPubkey).toBe('old');

    await act(async () => {
      await result.current.refresh();
    });

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(result.current.identity?.solanaPubkey).toBe('new');
  });

  it('handles storage=null gracefully', async () => {
    const { result } = renderHook(() => useMemberIdentity(null));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.identity).toBeNull();
  });
});
