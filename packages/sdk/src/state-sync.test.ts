import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createEncryptedBlob,
  openEncryptedBlob,
  SolanaStateSync,
  STATE_BLOB_VERSION,
  type EncryptedStateBlob,
} from './state-sync';
import { generateMlDsaKeypair, fromHex, toHex } from './pq-crypto';
import type { TreasuryState, Member } from './treasury';
import type { TreasuryWalletDescriptor } from './lit-client';

function createTestTreasuryState(syncKey: string): TreasuryState {
  const wallet: TreasuryWalletDescriptor = {
    pkpEthAddress: '0x1234',
    pkpTokenId: 'token-1',
    pkpPublicKey: '0xabcd',
    wrappedKeyId: 'wrap-1',
    solanaAddress: 'So11111111111111111111111111111111111111112',
    network: 'datil-test',
    createdAt: Date.now(),
    syncAccountPubkey: 'AC5iW7y9smtbaJehReMYHHiAhhzjp57PDKxqDu39Srt3',
    syncAccountSecretKey:
      'avfPBZQVJoW7ZydimkUyAP587DX8MpWyXTpA2yrcQcpkJnxnLLDJek87jyrpmsE3GWUVDhFedeGaJK1STsjpqYX',
  };
  const founder: Member = {
    solanaPubkey: 'Member1111111111111111111111111111111111111',
    label: 'Alice',
    pqPublicKey: toHex(generateMlDsaKeypair().publicKey),
    joinedAt: Date.now(),
  };
  return {
    wallet,
    members: [founder],
    threshold: 1,
    epoch: 0,
    proposals: {},
    updatedAt: Date.now(),
    syncKey,
  };
}

describe('createEncryptedBlob + openEncryptedBlob round-trip', () => {
  it('encrypts and decrypts a treasury state', async () => {
    const syncKey = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const state = createTestTreasuryState(syncKey);
    const signer = generateMlDsaKeypair();

    const blob = await createEncryptedBlob(state, signer.secretKey, signer.publicKey);
    expect(blob.v).toBe(STATE_BLOB_VERSION);
    expect(blob.cipher).toBe('aes-256-gcm');
    expect(blob.pqPublicKey).toBe(toHex(signer.publicKey));
    expect(blob.updatedAt).toBe(state.updatedAt);

    const decrypted = await openEncryptedBlob(blob, fromHex(syncKey));
    expect(decrypted).toEqual(state);
  });

  it('rejects a tampered ciphertext', async () => {
    const syncKey = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const state = createTestTreasuryState(syncKey);
    const signer = generateMlDsaKeypair();

    const blob = await createEncryptedBlob(state, signer.secretKey, signer.publicKey);
    // flip one nibble in ciphertext
    blob.ciphertext = blob.ciphertext.slice(0, -1) + (blob.ciphertext.slice(-1) === '0' ? '1' : '0');

    await expect(openEncryptedBlob(blob, fromHex(syncKey))).rejects.toThrow('blob signature invalid');
  });

  it('rejects an unsupported blob version', async () => {
    const syncKey = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const state = createTestTreasuryState(syncKey);
    const signer = generateMlDsaKeypair();

    const blob = await createEncryptedBlob(state, signer.secretKey, signer.publicKey);
    blob.v = 999;

    await expect(openEncryptedBlob(blob, fromHex(syncKey))).rejects.toThrow('unsupported blob version');
  });
});

describe('SolanaStateSync', () => {
  let mockConnection: any;
  let sync: SolanaStateSync;

  beforeEach(() => {
    let onLogsCallback: ((logs: { logs: string[] }) => void) | null = null;
    mockConnection = {
      getSignaturesForAddress: vi.fn().mockResolvedValue([]),
      sendTransaction: vi.fn().mockResolvedValue('mock-sig'),
      confirmTransaction: vi.fn().mockResolvedValue({}),
      onLogs: vi.fn((_filter: unknown, callback: (logs: { logs: string[] }) => void) => {
        onLogsCallback = callback;
        return 42; // subscription id
      }),
      removeOnLogsListener: vi.fn(),
      _triggerLogs: async (logs: string[]) => {
        if (onLogsCallback) await Promise.resolve(onLogsCallback({ logs }));
      },
    };

    // Patch the Connection constructor by overriding the internal property
    sync = new SolanaStateSync({
      rpcUrl: 'http://localhost:8899',
      syncAccountPubkey: 'AC5iW7y9smtbaJehReMYHHiAhhzjp57PDKxqDu39Srt3',
      syncAccountSecretKey:
        'avfPBZQVJoW7ZydimkUyAP587DX8MpWyXTpA2yrcQcpkJnxnLLDJek87jyrpmsE3GWUVDhFedeGaJK1STsjpqYX',
      syncKey: toHex(crypto.getRandomValues(new Uint8Array(32))),
    });
    // Replace the internal Connection with our mock
    (sync as any).conn = mockConnection;
  });

  it('starts in idle status', () => {
    expect(sync.status()).toBe('idle');
  });

  it('transitions to syncing during publish', async () => {
    const syncKey = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const state = createTestTreasuryState(syncKey);
    const signer = generateMlDsaKeypair();

    const publishPromise = sync.publish(state, signer.secretKey, signer.publicKey);
    expect(sync.status()).toBe('syncing');
    await publishPromise;
    expect(sync.status()).toBe('idle');
  });

  it('subscribes via onLogs and unsubscribes cleanly', () => {
    const onUpdate = vi.fn();
    sync.subscribe(onUpdate);

    expect(mockConnection.onLogs).toHaveBeenCalledTimes(1);
    expect(mockConnection.onLogs).toHaveBeenCalledWith(
      expect.any(Object), // PublicKey instance
      expect.any(Function),
      'confirmed',
    );

    sync.unsubscribe();
    expect(mockConnection.removeOnLogsListener).toHaveBeenCalledTimes(1);
    expect(mockConnection.removeOnLogsListener).toHaveBeenCalledWith(42);
  });
});
