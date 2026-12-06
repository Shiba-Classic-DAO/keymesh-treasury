/**
 * Shared encrypted state sync for KEYMESH Treasury.
 *
 * Each treasury has a dedicated Solana account that stores an encrypted blob
 * of the canonical TreasuryState. The blob is encrypted with AES-256-GCM
 * using a syncKey that lives inside TreasuryState, so every member who has
 * the state locally can also decrypt the remote copy.
 *
 * The blob is additionally signed with ML-DSA-65 by the member who publishes
 * the change, providing off-chain attestation of the state revision.
 *
 * Trust rules for a remote blob (see `verifyRemoteState`):
 *   1. The signer's ML-DSA key must belong to a member of the locally trusted
 *      state. The key the blob carries is only used to look that member up.
 *   2. The decrypted state must pass a schema check.
 *   3. If the remote state changes the configuration (wallet, members,
 *      threshold, syncKey), it must carry ML-DSA config attestations from at
 *      least `threshold` distinct members of the trusted configuration.
 *   3a. Exception: a state that only fills EMPTY key slots of existing
 *      members, each backed by a valid key card (`member-keys.ts`), needs no
 *      M-of-N. Rule 1 still holds: a trusted member publishes it, because an
 *      invitee has no syncKey yet and cannot write a blob.
 *   4. The cursor (`lastKnownUpdatedAt`) only advances after 1-3 succeed, so a
 *      bad blob with a far-future timestamp cannot block later valid updates.
 *
 * Conflict resolution is last-write-wins based on TreasuryState.updatedAt.
 *
 * Known gap: the syncKey is shared by all members and is not rotated when a
 * member is removed, so a removed member can still read (not write) later
 * state. Members now carry an ML-KEM key (`member-keys.ts`); sealing the
 * rotated key to each remaining member is not built yet.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { sha256 } from '@noble/hashes/sha2';
import { aesGcmEncrypt, aesGcmDecrypt, mlDsaSign, mlDsaVerify, toHex, fromHex } from './pq-crypto';
import type { ConfigAttestation, TreasuryState } from './treasury';
import { keySlotFills } from './member-keys';

// ──────────────────────────────────────────────────────────────────────────────
// Blob format — versioned so future migrations are graceful
// ──────────────────────────────────────────────────────────────────────────────

export const STATE_BLOB_VERSION = 1;

export interface EncryptedStateBlob {
  v: number; // STATE_BLOB_VERSION
  cipher: 'aes-256-gcm';
  ciphertext: string; // hex
  iv: string; // hex (12 bytes)
  pqSignature: string; // hex: ML-DSA-65 signature
  pqPublicKey: string; // hex: signer's ML-DSA pubkey
  updatedAt: number; // epoch ms from TreasuryState.updatedAt
}

// ──────────────────────────────────────────────────────────────────────────────
// StateSyncChannel — abstract interface
// ──────────────────────────────────────────────────────────────────────────────

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';

export interface StateSyncChannel {
  /** Publish the current treasury state to the shared channel. */
  publish(
    state: TreasuryState,
    signerPqSecretKey: Uint8Array,
    signerPqPublicKey: Uint8Array,
  ): Promise<void>;
  /** Start polling for remote updates. Calls onUpdate when a newer state is found. */
  subscribe(onUpdate: (state: TreasuryState) => void): void;
  /** Stop polling. */
  unsubscribe(): void;
  /** Current sync status. */
  status(): SyncStatus;
  /** Force a single sync check. */
  checkNow(): Promise<void>;
}

// ──────────────────────────────────────────────────────────────────────────────
// SolanaStateSync — stores the encrypted blob via Solana Memo transactions
// ──────────────────────────────────────────────────────────────────────────────

export interface SolanaStateSyncOptions {
  rpcUrl: string;
  syncAccountPubkey: string;
  syncAccountSecretKey: string;
  /** The 32-byte sync key (hex string) used to decrypt remote state blobs. */
  syncKey: string;
  /**
   * Returns the locally trusted state. Remote blobs are verified against it:
   * the signer must be one of its members, and a change of members, threshold,
   * wallet or syncKey needs M-of-N signatures of its members. Without a
   * trusted state no remote blob is adopted.
   */
  getTrustedState: () => TreasuryState | null;
}

export class SolanaStateSync implements StateSyncChannel {
  private readonly conn: Connection;
  private readonly syncKeypair: Keypair;
  private readonly syncPubkey: PublicKey;
  private readonly syncKey: Uint8Array;
  private readonly getTrustedState: () => TreasuryState | null;
  private logSubscriptionId: number | null = null;
  private onUpdate: ((state: TreasuryState) => void) | null = null;
  private currentStatus: SyncStatus = 'idle';
  private lastKnownUpdatedAt = 0;

  constructor(opts: SolanaStateSyncOptions) {
    this.conn = new Connection(opts.rpcUrl, 'confirmed');
    this.syncKeypair = Keypair.fromSecretKey(bs58.decode(opts.syncAccountSecretKey));
    this.syncPubkey = new PublicKey(opts.syncAccountPubkey);
    this.syncKey = fromHex(opts.syncKey);
    this.getTrustedState = opts.getTrustedState;
  }

  status(): SyncStatus {
    return this.currentStatus;
  }

  /** Timestamp of the newest remote state that passed verification. */
  cursor(): number {
    return this.lastKnownUpdatedAt;
  }

  async publish(
    state: TreasuryState,
    signerPqSecretKey: Uint8Array,
    signerPqPublicKey: Uint8Array,
  ): Promise<void> {
    this.currentStatus = 'syncing';
    try {
      const blob = await createEncryptedBlob(state, signerPqSecretKey, signerPqPublicKey);
      const memoText = JSON.stringify(blob);
      await this.writeMemo(memoText);
      this.lastKnownUpdatedAt = Math.max(this.lastKnownUpdatedAt, state.updatedAt);
      this.currentStatus = 'idle';
    } catch (err) {
      this.currentStatus = 'error';
      throw err;
    }
  }

  subscribe(onUpdate: (state: TreasuryState) => void): void {
    this.onUpdate = onUpdate;

    // Use Solana WebSocket logs subscription for push-based updates.
    // We filter for transactions that mention the sync account.
    this.logSubscriptionId = this.conn.onLogs(
      this.syncPubkey,
      (logs) => {
        // The Memo program emits the memo text in the log output.
        void this.handleLogUpdate(logs.logs);
      },
      'confirmed',
    );

    // One initial fetch in case updates arrived while we were offline.
    void this.checkNow();
  }

  unsubscribe(): void {
    if (this.logSubscriptionId !== null) {
      this.conn.removeOnLogsListener(this.logSubscriptionId);
      this.logSubscriptionId = null;
    }
    this.onUpdate = null;
  }

  async checkNow(): Promise<void> {
    if (!this.onUpdate) return;
    this.currentStatus = 'syncing';
    try {
      const blob = await this.fetchLatestBlob();
      if (blob) await this.ingestBlob(blob);
      this.currentStatus =
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle';
    } catch {
      this.currentStatus =
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error';
    }
  }

  /**
   * The one path every remote blob takes. Verifies the blob against the
   * trusted local state and only then advances the cursor and hands the state
   * to the consumer. Returns true if the state was adopted.
   */
  async ingestBlob(blob: EncryptedStateBlob): Promise<boolean> {
    if (!this.onUpdate) return false;
    if (typeof blob.updatedAt !== 'number' || blob.updatedAt <= this.lastKnownUpdatedAt) {
      return false;
    }
    const trusted = this.getTrustedState();
    if (!trusted) return false;
    let state: TreasuryState;
    try {
      state = await verifyRemoteState(blob, this.syncKey, trusted);
    } catch {
      return false;
    }
    this.lastKnownUpdatedAt = blob.updatedAt;
    this.onUpdate(state);
    return true;
  }

  private async handleLogUpdate(logLines: string[]): Promise<void> {
    if (!this.onUpdate) return;
    for (const line of logLines) {
      const jsonStart = line.indexOf('{');
      if (jsonStart === -1) continue;
      let blob: EncryptedStateBlob;
      try {
        blob = JSON.parse(line.slice(jsonStart));
      } catch {
        continue;
      }
      if (blob?.v !== STATE_BLOB_VERSION) continue;
      await this.ingestBlob(blob);
    }
  }

  // ─── internal helpers ───

  private async writeMemo(memoText: string): Promise<string> {
    const memoProgram = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
    const data = Buffer.from(memoText, 'utf-8');
    const tx = new Transaction().add(
      new TransactionInstruction({
        keys: [{ pubkey: this.syncKeypair.publicKey, isSigner: true, isWritable: false }],
        programId: memoProgram,
        data,
      }),
    );
    const signature = await this.conn.sendTransaction(tx, [this.syncKeypair], {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
    await this.conn.confirmTransaction(signature, 'confirmed');
    return signature;
  }

  /** Fetch the latest raw blob without decrypting. Useful when the consumer holds the syncKey. */
  async fetchLatestBlob(): Promise<EncryptedStateBlob | null> {
    const sigs = await this.conn.getSignaturesForAddress(this.syncPubkey, { limit: 20 });
    for (const sigInfo of sigs) {
      if (!sigInfo.memo) continue;
      try {
        const clean = sigInfo.memo.replace(/^\[\d+\]\s*/, '');
        const blob: EncryptedStateBlob = JSON.parse(clean);
        if (blob.v !== STATE_BLOB_VERSION) continue;
        return blob;
      } catch {
        continue;
      }
    }
    return null;
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Blob cryptography
// ──────────────────────────────────────────────────────────────────────────────

export async function createEncryptedBlob(
  state: TreasuryState,
  signerPqSecretKey: Uint8Array,
  signerPqPublicKey: Uint8Array,
): Promise<EncryptedStateBlob> {
  const syncKey = fromHex(state.syncKey);
  const plaintext = new TextEncoder().encode(JSON.stringify(state));
  const { ciphertext, iv } = await aesGcmEncrypt(syncKey, plaintext);

  const signPayload = new TextEncoder().encode(
    toHex(ciphertext) + ':' + toHex(iv) + ':' + String(state.updatedAt),
  );
  const signature = mlDsaSign(signerPqSecretKey, signPayload);

  return {
    v: STATE_BLOB_VERSION,
    cipher: 'aes-256-gcm',
    ciphertext: toHex(ciphertext),
    iv: toHex(iv),
    pqSignature: toHex(signature),
    pqPublicKey: toHex(signerPqPublicKey),
    updatedAt: state.updatedAt,
  };
}

/**
 * Check the blob signature against a given ML-DSA public key and decrypt.
 * The caller decides which key is trusted; see `verifyRemoteState`.
 */
export async function openEncryptedBlob(
  blob: EncryptedStateBlob,
  syncKey: Uint8Array,
  trustedSignerPqPublicKey: Uint8Array,
): Promise<unknown> {
  if (blob.v !== STATE_BLOB_VERSION) {
    throw new Error(`unsupported blob version ${blob.v}`);
  }
  const signPayload = new TextEncoder().encode(
    blob.ciphertext + ':' + blob.iv + ':' + String(blob.updatedAt),
  );
  const sigValid = mlDsaVerify(trustedSignerPqPublicKey, signPayload, fromHex(blob.pqSignature));
  if (!sigValid) throw new Error('blob signature invalid');

  const plaintext = await aesGcmDecrypt(syncKey, fromHex(blob.ciphertext), fromHex(blob.iv));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

// ──────────────────────────────────────────────────────────────────────────────
// Remote state verification
// ──────────────────────────────────────────────────────────────────────────────

const isStr = (x: unknown): x is string => typeof x === 'string';
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** Structural check of a decrypted state. Throws with the first problem found. */
export function assertTreasuryStateShape(x: unknown): asserts x is TreasuryState {
  const fail = (what: string): never => {
    throw new Error(`invalid treasury state: ${what}`);
  };
  if (!isObj(x)) fail('not an object');
  const s = x as Record<string, unknown>;
  const w = s.wallet;
  if (!isObj(w)) fail('wallet');
  const wallet = w as Record<string, unknown>;
  for (const k of [
    'multisigAddress',
    'createKey',
    'solanaAddress',
    'programId',
    'network',
    'syncAccountPubkey',
    'syncAccountSecretKey',
  ]) {
    if (!isStr(wallet[k])) fail(`wallet.${k}`);
  }
  if (wallet.network !== 'solana-devnet' && wallet.network !== 'solana-mainnet') {
    fail('wallet.network');
  }
  if (!isNum(wallet.vaultIndex) || !isNum(wallet.createdAt)) fail('wallet numbers');
  if (!Array.isArray(s.members) || s.members.length === 0) fail('members');
  for (const m of s.members as unknown[]) {
    if (!isObj(m) || !isStr(m.solanaPubkey) || !isStr(m.label) || !isNum(m.joinedAt)) {
      fail('member');
    }
    const mm = m as Record<string, unknown>;
    if (mm.pqPublicKey !== undefined && !isStr(mm.pqPublicKey)) fail('member.pqPublicKey');
    if (mm.kemPublicKey !== undefined && !isStr(mm.kemPublicKey)) fail('member.kemPublicKey');
  }
  const members = s.members as { solanaPubkey: string }[];
  if (new Set(members.map((m) => m.solanaPubkey)).size !== members.length) {
    fail('duplicate member');
  }
  if (!Number.isInteger(s.threshold) || (s.threshold as number) < 1) fail('threshold');
  if ((s.threshold as number) > members.length) fail('threshold exceeds members');
  if (!isNum(s.epoch) || !isNum(s.updatedAt)) fail('epoch/updatedAt');
  if (!isStr(s.syncKey) || !/^[0-9a-f]{64}$/i.test(s.syncKey)) fail('syncKey');
  if (!isObj(s.proposals)) fail('proposals');
  for (const ps of Object.values(s.proposals as Record<string, unknown>)) {
    if (!isObj(ps) || !isObj(ps.proposal) || !Array.isArray(ps.approvals) || !isStr(ps.status)) {
      fail('proposal');
    }
  }
  if (s.configAttestations !== undefined) {
    if (!Array.isArray(s.configAttestations)) fail('configAttestations');
    for (const a of s.configAttestations as unknown[]) {
      if (!isObj(a) || !isStr(a.memberPubkey) || !isStr(a.pqSignature)) fail('configAttestation');
    }
  }
  if (s.keyCards !== undefined && !isObj(s.keyCards)) fail('keyCards');
}

// v2: members carry their ML-KEM key. A v1 attestation does not verify under v2.
const CONFIG_DOMAIN = 'keymesh/treasury-config/v2';

function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonicalJson).join(',') + ']';
  if (isObj(x)) {
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(x[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(x);
}

/**
 * SHA-256 over the configuration of a treasury state: wallet, members
 * (key, ML-DSA key, ML-KEM key, label), threshold and syncKey. Proposals and timestamps are
 * not part of it.
 */
export function configDigest(state: TreasuryState): Uint8Array {
  const members = [...state.members]
    .map((m) => ({
      solanaPubkey: m.solanaPubkey,
      pqPublicKey: m.pqPublicKey ?? '',
      kemPublicKey: m.kemPublicKey ?? '',
      label: m.label,
    }))
    .sort((a, b) =>
      a.solanaPubkey < b.solanaPubkey ? -1 : a.solanaPubkey > b.solanaPubkey ? 1 : 0,
    );
  const body = canonicalJson({
    domain: CONFIG_DOMAIN,
    wallet: state.wallet,
    members,
    threshold: state.threshold,
    syncKey: state.syncKey,
  });
  return sha256(new TextEncoder().encode(body));
}

/** A member signs the configuration of `state` with their ML-DSA key. */
export function signConfig(
  state: TreasuryState,
  memberPubkey: string,
  pqSecretKey: Uint8Array,
): ConfigAttestation {
  return { memberPubkey, pqSignature: toHex(mlDsaSign(pqSecretKey, configDigest(state))) };
}

/**
 * Number of distinct members of `trusted` whose ML-DSA config attestation in
 * `candidate` verifies over `configDigest(candidate)`.
 */
export function countConfigApprovals(candidate: TreasuryState, trusted: TreasuryState): number {
  const digest = configDigest(candidate);
  const keys = new Map(
    trusted.members
      .filter((m) => m.pqPublicKey)
      .map((m) => [m.solanaPubkey, m.pqPublicKey as string]),
  );
  const ok = new Set<string>();
  for (const a of candidate.configAttestations ?? []) {
    const pk = keys.get(a.memberPubkey);
    if (!pk || ok.has(a.memberPubkey)) continue;
    try {
      if (mlDsaVerify(fromHex(pk), digest, fromHex(a.pqSignature))) ok.add(a.memberPubkey);
    } catch {
      // malformed hex: not counted
    }
  }
  return ok.size;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Verify a remote blob against the locally trusted state and return the
 * decrypted state. Throws if any rule fails; see the module comment.
 */
export async function verifyRemoteState(
  blob: EncryptedStateBlob,
  syncKey: Uint8Array,
  trusted: TreasuryState,
): Promise<TreasuryState> {
  if (!isObj(blob) || blob.v !== STATE_BLOB_VERSION) throw new Error('unsupported blob');
  if (!isStr(blob.pqPublicKey) || !isStr(blob.pqSignature) || !isNum(blob.updatedAt)) {
    throw new Error('malformed blob');
  }
  const claimed = blob.pqPublicKey.toLowerCase();
  const signer = trusted.members.find((m) => m.pqPublicKey?.toLowerCase() === claimed);
  if (!signer?.pqPublicKey) throw new Error('blob signer is not a trusted member');

  const decoded = await openEncryptedBlob(blob, syncKey, fromHex(signer.pqPublicKey));
  assertTreasuryStateShape(decoded);
  if (decoded.updatedAt !== blob.updatedAt) throw new Error('blob timestamp mismatch');

  if (!sameBytes(configDigest(decoded), configDigest(trusted))) {
    // Empty-slot fill backed by key cards: no M-of-N needed (member-keys.ts).
    const fills = keySlotFills(decoded, trusted);
    if (fills && fills.length > 0) return decoded;
    const approvals = countConfigApprovals(decoded, trusted);
    if (approvals < trusted.threshold) {
      throw new Error(
        `configuration change carries ${approvals} of ${trusted.threshold} required member signatures`,
      );
    }
  }
  return decoded;
}
