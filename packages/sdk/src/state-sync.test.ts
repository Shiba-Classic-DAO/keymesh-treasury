// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  Keypair,
  Transaction,
  VersionedTransaction,
  type Connection,
  type PublicKey,
} from '@solana/web3.js';
import { RECORD_HEADER_SIZE, SPL_RECORD_PROGRAM_ID, encodePayload } from './record-transport';
import bs58 from 'bs58';
import {
  createEncryptedBlob,
  openEncryptedBlob,
  verifyRemoteState,
  signConfig,
  configDigest,
  SolanaStateSync,
  STATE_BLOB_VERSION,
  type EncryptedStateBlob,
} from './state-sync';
import { generateMlDsaKeypair, fromHex, toHex, type MlDsaKeypair } from './pq-crypto';
import { addMember, type TreasuryState, type Member } from './treasury';
import { makeWalletDescriptor } from './__fixtures__/wallet';

interface TestMember {
  member: Member;
  pq: MlDsaKeypair;
}

function makeMember(label: string): TestMember {
  const pq = generateMlDsaKeypair();
  return {
    pq,
    member: {
      solanaPubkey: Keypair.generate().publicKey.toBase58(),
      label,
      pqPublicKey: toHex(pq.publicKey),
      joinedAt: 1,
    },
  };
}

function makeState(members: TestMember[], threshold: number, syncKey: string): TreasuryState {
  return {
    wallet: makeWalletDescriptor(),
    members: members.map((m) => m.member),
    threshold,
    epoch: 0,
    proposals: {},
    updatedAt: 1_000,
    syncKey,
  };
}

const newSyncKey = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

describe('createEncryptedBlob + openEncryptedBlob round-trip', () => {
  it('encrypts and decrypts a treasury state', async () => {
    const syncKey = newSyncKey();
    const alice = makeMember('Alice');
    const state = makeState([alice], 1, syncKey);

    const blob = await createEncryptedBlob(state, alice.pq.secretKey, alice.pq.publicKey);
    expect(blob.v).toBe(STATE_BLOB_VERSION);
    expect(blob.cipher).toBe('aes-256-gcm');
    expect(blob.pqPublicKey).toBe(toHex(alice.pq.publicKey));
    expect(blob.updatedAt).toBe(state.updatedAt);

    const decrypted = await openEncryptedBlob(blob, fromHex(syncKey), alice.pq.publicKey);
    expect(decrypted).toEqual(state);
  });

  it('rejects a tampered ciphertext', async () => {
    const syncKey = newSyncKey();
    const alice = makeMember('Alice');
    const blob = await createEncryptedBlob(
      makeState([alice], 1, syncKey),
      alice.pq.secretKey,
      alice.pq.publicKey,
    );
    blob.ciphertext =
      blob.ciphertext.slice(0, -1) + (blob.ciphertext.slice(-1) === '0' ? '1' : '0');
    await expect(openEncryptedBlob(blob, fromHex(syncKey), alice.pq.publicKey)).rejects.toThrow(
      'blob signature invalid',
    );
  });

  it('rejects an unsupported blob version', async () => {
    const syncKey = newSyncKey();
    const alice = makeMember('Alice');
    const blob = await createEncryptedBlob(
      makeState([alice], 1, syncKey),
      alice.pq.secretKey,
      alice.pq.publicKey,
    );
    blob.v = 999;
    await expect(openEncryptedBlob(blob, fromHex(syncKey), alice.pq.publicKey)).rejects.toThrow(
      'unsupported blob version',
    );
  });
});

describe('verifyRemoteState', () => {
  const alice = makeMember('Alice');
  const bob = makeMember('Bob');
  const carol = makeMember('Carol');
  const syncKey = newSyncKey();
  const trusted = makeState([alice, bob], 2, syncKey);

  it('accepts a newer state signed by a trusted member with the same configuration', async () => {
    const remote = { ...trusted, updatedAt: 2_000, epoch: 1 };
    const blob = await createEncryptedBlob(remote, bob.pq.secretKey, bob.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).resolves.toEqual(remote);
  });

  it('rejects a blob signed by a foreign key, even though the signature itself is valid', async () => {
    const mallory = makeMember('Mallory');
    const remote = { ...trusted, updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, mallory.pq.secretKey, mallory.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /not a trusted member/,
    );
  });

  it('rejects a blob that names a member key but was signed by another key', async () => {
    const mallory = makeMember('Mallory');
    const remote = { ...trusted, updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, mallory.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /signature invalid/,
    );
  });

  it('rejects a member change signed by only one of two required members', async () => {
    const changed = { ...addMember(trusted, carol.member), updatedAt: 2_000 };
    const withOne = {
      ...changed,
      configAttestations: [signConfig(changed, alice.member.solanaPubkey, alice.pq.secretKey)],
    };
    const blob = await createEncryptedBlob(withOne, alice.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /1 of 2 required/,
    );
  });

  it('rejects a threshold change without signatures', async () => {
    const remote = { ...trusted, threshold: 1, updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, alice.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /0 of 2 required/,
    );
  });

  it('does not count config signatures from members the trusted state does not know', async () => {
    const changed = { ...addMember(trusted, carol.member), updatedAt: 2_000 };
    const remote = {
      ...changed,
      configAttestations: [
        signConfig(changed, alice.member.solanaPubkey, alice.pq.secretKey),
        signConfig(changed, carol.member.solanaPubkey, carol.pq.secretKey),
      ],
    };
    const blob = await createEncryptedBlob(remote, alice.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /1 of 2 required/,
    );
  });

  it('accepts a member change carrying M-of-N signatures of the trusted members', async () => {
    const changed = { ...addMember(trusted, carol.member), updatedAt: 2_000 };
    const remote = {
      ...changed,
      configAttestations: [
        signConfig(changed, alice.member.solanaPubkey, alice.pq.secretKey),
        signConfig(changed, bob.member.solanaPubkey, bob.pq.secretKey),
      ],
    };
    const blob = await createEncryptedBlob(remote, bob.pq.secretKey, bob.pq.publicKey);
    const adopted = await verifyRemoteState(blob, fromHex(syncKey), trusted);
    expect(adopted.members).toHaveLength(3);
  });

  it('treats a changed treasury address as a configuration change', async () => {
    const remote = {
      ...trusted,
      wallet: { ...trusted.wallet, solanaAddress: Keypair.generate().publicKey.toBase58() },
      updatedAt: 2_000,
    };
    expect(configDigest(remote)).not.toEqual(configDigest(trusted));
    const blob = await createEncryptedBlob(remote, alice.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(/required/);
  });

  it('rejects a decrypted state that fails the schema check', async () => {
    const broken = { ...trusted, members: 'nope', updatedAt: 2_000 } as unknown as TreasuryState;
    const blob = await createEncryptedBlob(broken, alice.pq.secretKey, alice.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /invalid treasury state/,
    );
  });
});

describe('SolanaStateSync', () => {
  type MockConnection = Pick<
    Connection,
    | 'getAccountInfo'
    | 'getMinimumBalanceForRentExemption'
    | 'getLatestBlockhash'
    | 'sendRawTransaction'
    | 'getSignatureStatuses'
    | 'getBlockHeight'
    | 'onAccountChange'
    | 'removeAccountChangeListener'
  >;
  let mockConnection: { [K in keyof MockConnection]: ReturnType<typeof vi.fn> };
  let sync: SolanaStateSync;
  const alice = makeMember('Alice');
  const bob = makeMember('Bob');
  const syncKey = newSyncKey();
  let trusted: TreasuryState;

  beforeEach(() => {
    trusted = makeState([alice, bob], 1, syncKey);
    mockConnection = {
      getAccountInfo: vi.fn().mockResolvedValue(null),
      getMinimumBalanceForRentExemption: vi.fn().mockResolvedValue(1_000_000),
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 1,
      }),
      sendRawTransaction: vi.fn().mockResolvedValue('mock-sig'),
      getSignatureStatuses: vi
        .fn()
        .mockResolvedValue({ value: [{ err: null, confirmationStatus: 'confirmed' }] }),
      getBlockHeight: vi.fn().mockResolvedValue(0),
      onAccountChange: vi.fn().mockReturnValue(42),
      removeAccountChangeListener: vi.fn().mockResolvedValue(undefined),
    };
    const syncAccount = Keypair.generate();
    sync = new SolanaStateSync({
      rpcUrl: 'http://localhost:8899',
      syncAccountPubkey: syncAccount.publicKey.toBase58(),
      syncAccountSecretKey: bs58.encode(syncAccount.secretKey),
      syncKey,
      getTrustedState: () => trusted,
    });
    // Replace the internal Connection with the mock (test-only access).
    (sync as unknown as { conn: unknown }).conn = mockConnection;
  });

  it('starts in idle status', () => {
    expect(sync.status()).toBe('idle');
  });

  it('transitions to syncing during publish', async () => {
    const publishPromise = sync.publish(trusted, alice.pq.secretKey, alice.pq.publicKey);
    expect(sync.status()).toBe('syncing');
    await publishPromise;
    expect(sync.status()).toBe('idle');
  });

  it('subscribes to the record account and unsubscribes cleanly', async () => {
    sync.subscribe(vi.fn());
    await vi.waitFor(() => expect(mockConnection.onAccountChange).toHaveBeenCalledTimes(1));
    const [address] = mockConnection.onAccountChange.mock.calls[0];
    expect((address as PublicKey).equals(await sync.recordAddress())).toBe(true);
    sync.unsubscribe();
    expect(mockConnection.removeAccountChangeListener).toHaveBeenCalledWith(42);
  });

  it('a bad blob with a far-future timestamp does not advance the cursor', async () => {
    const onUpdate = vi.fn();
    sync.subscribe(onUpdate);
    const mallory = makeMember('Mallory');
    const bad = await createEncryptedBlob(
      { ...trusted, updatedAt: 9_999_999_999_999 },
      mallory.pq.secretKey,
      mallory.pq.publicKey,
    );
    expect(await sync.ingestBlob(bad)).toBe(false);
    expect(sync.cursor()).toBe(0);

    // a later, valid update is still accepted
    const good = await createEncryptedBlob(
      { ...trusted, updatedAt: 2_000 },
      bob.pq.secretKey,
      bob.pq.publicKey,
    );
    expect(await sync.ingestBlob(good)).toBe(true);
    expect(sync.cursor()).toBe(2_000);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('a blob whose timestamp field was raised after signing does not advance the cursor', async () => {
    sync.subscribe(vi.fn());
    const blob: EncryptedStateBlob = await createEncryptedBlob(
      { ...trusted, updatedAt: 2_000 },
      bob.pq.secretKey,
      bob.pq.publicKey,
    );
    blob.updatedAt = 9_999_999_999_999;
    expect(await sync.ingestBlob(blob)).toBe(false);
    expect(sync.cursor()).toBe(0);
  });

  it('checkNow adopts a verified blob from the record account', async () => {
    const onUpdate = vi.fn();
    const blob = await createEncryptedBlob(
      { ...trusted, updatedAt: 3_000 },
      alice.pq.secretKey,
      alice.pq.publicKey,
    );
    const payload = encodePayload(new TextEncoder().encode(JSON.stringify(blob)));
    const data = new Uint8Array(RECORD_HEADER_SIZE + payload.length);
    data[0] = 1;
    data.set(payload, RECORD_HEADER_SIZE);
    mockConnection.getAccountInfo.mockResolvedValue({
      owner: SPL_RECORD_PROGRAM_ID,
      data: Buffer.from(data),
      lamports: 1_000_000,
      executable: false,
    });
    sync.subscribe(onUpdate);
    await sync.checkNow();
    expect(onUpdate).toHaveBeenCalled();
    expect(sync.cursor()).toBe(3_000);
  });
  it('every transaction publish sends fits into one Solana transaction (1232 bytes)', async () => {
    const sizes: number[] = [];
    const measure = (tx: unknown) => {
      if (tx instanceof VersionedTransaction) sizes.push(tx.serialize().length);
      else {
        const legacy = tx as Transaction;
        legacy.recentBlockhash ??= Keypair.generate().publicKey.toBase58();
        legacy.feePayer ??= Keypair.generate().publicKey;
        let n = Infinity;
        try {
          n = legacy.serializeMessage().length + 1 + 64 * legacy.signatures.length;
        } catch {
          // too large to even build
        }
        sizes.push(n);
      }
    };
    for (const fn of ['sendTransaction', 'sendRawTransaction'] as const) {
      const m = (mockConnection as unknown as Record<string, ReturnType<typeof vi.fn> | undefined>)[
        fn
      ];
      m?.mockImplementation(async (tx: unknown) => {
        if (tx instanceof Uint8Array) sizes.push(tx.length);
        else measure(tx);
        return 'mock-sig';
      });
    }
    await sync.publish(trusted, alice.pq.secretKey, alice.pq.publicKey);
    expect(sizes.length).toBeGreaterThan(0);
    for (const n of sizes) expect(n).toBeLessThanOrEqual(1232);
  });
});
