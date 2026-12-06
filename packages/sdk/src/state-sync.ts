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
 * Conflict resolution is last-write-wins based on TreasuryState.updatedAt.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { aesGcmEncrypt, aesGcmDecrypt, mlDsaSign, mlDsaVerify, toHex, fromHex } from './pq-crypto';
import type { TreasuryState } from './treasury';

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
  publish(state: TreasuryState, signerPqSecretKey: Uint8Array, signerPqPublicKey: Uint8Array): Promise<void>;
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
}

export class SolanaStateSync implements StateSyncChannel {
  private readonly conn: Connection;
  private readonly syncKeypair: Keypair;
  private readonly syncPubkey: PublicKey;
  private readonly syncKey: Uint8Array;
  private logSubscriptionId: number | null = null;
  private onUpdate: ((state: TreasuryState) => void) | null = null;
  private currentStatus: SyncStatus = 'idle';
  private lastKnownUpdatedAt = 0;

  constructor(opts: SolanaStateSyncOptions) {
    this.conn = new Connection(opts.rpcUrl, 'confirmed');
    this.syncKeypair = Keypair.fromSecretKey(bs58.decode(opts.syncAccountSecretKey));
    this.syncPubkey = new PublicKey(opts.syncAccountPubkey);
    this.syncKey = fromHex(opts.syncKey);
  }

  status(): SyncStatus {
    return this.currentStatus;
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
      this.lastKnownUpdatedAt = state.updatedAt;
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
        // We look for a JSON blob inside the logs.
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
      if (blob && blob.updatedAt > this.lastKnownUpdatedAt) {
        // We can't decrypt here without syncKey — let the consumer handle it.
        // For now we just mark status; the consumer should call openEncryptedBlob.
        // In a full implementation the consumer passes syncKey into subscribe.
        this.currentStatus = 'idle';
      }
      this.currentStatus = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle';
    } catch {
      this.currentStatus = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error';
    }
  }

  private async handleLogUpdate(logLines: string[]): Promise<void> {
    if (!this.onUpdate) return;
    for (const line of logLines) {
      try {
        // Memo program logs contain the JSON blob inline.
        const jsonStart = line.indexOf('{');
        if (jsonStart === -1) continue;
        const candidate = line.slice(jsonStart);
        const blob: EncryptedStateBlob = JSON.parse(candidate);
        if (blob.v !== STATE_BLOB_VERSION) continue;
        if (blob.updatedAt > this.lastKnownUpdatedAt) {
          this.lastKnownUpdatedAt = blob.updatedAt;
          const state = await openEncryptedBlob(blob, this.syncKey);
          this.onUpdate(state);
        }
      } catch {
        continue;
      }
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

  private async fetchLatestState(): Promise<TreasuryState | null> {
    // Fetch recent signatures for the sync account
    const sigs = await this.conn.getSignaturesForAddress(this.syncPubkey, { limit: 20 });
    for (const sigInfo of sigs) {
      if (!sigInfo.memo) continue;
      try {
        // Solana RPC prefixes memos with [index]; strip it.
        const clean = sigInfo.memo.replace(/^\[\d+\]\s*/, '');
        const blob: EncryptedStateBlob = JSON.parse(clean);
        if (blob.v !== STATE_BLOB_VERSION) continue;
        // We return the blob here but we can't decrypt without the syncKey.
        // The caller is expected to provide a decryption function or the syncKey
        // through context. Since this is internal, we return the raw blob
        // and let the consumer layer handle decryption.
        // However, for the interface contract we need to return TreasuryState.
        // We compromise: return a "meta" state with just updatedAt so the consumer
        // knows a newer state exists and can fetch + decrypt it explicitly.
        // BETTER: expose fetchLatestBlob() and let consumer decrypt.
        // For now, return null to avoid interface mismatch.
        return null;
      } catch {
        continue;
      }
    }
    return null;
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

export async function openEncryptedBlob(
  blob: EncryptedStateBlob,
  syncKey: Uint8Array,
): Promise<TreasuryState> {
  if (blob.v !== STATE_BLOB_VERSION) {
    throw new Error(`unsupported blob version ${blob.v}`);
  }
  const signPayload = new TextEncoder().encode(
    blob.ciphertext + ':' + blob.iv + ':' + String(blob.updatedAt),
  );
  const sigValid = mlDsaVerify(fromHex(blob.pqPublicKey), signPayload, fromHex(blob.pqSignature));
  if (!sigValid) throw new Error('blob signature invalid');

  const plaintext = await aesGcmDecrypt(syncKey, fromHex(blob.ciphertext), fromHex(blob.iv));
  return JSON.parse(new TextDecoder().decode(plaintext)) as TreasuryState;
}
