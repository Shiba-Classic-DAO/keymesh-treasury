/**
 * Transport for the encrypted state blob: an SPL Record account.
 *
 * Why not Memo: a state blob is far larger than one Solana transaction.
 * The ML-DSA-65 signature alone is 3309 bytes; a one-member state measured
 * 20 006 characters as JSON (06.12.2026), while a whole transaction may be
 * 1232 bytes. The earlier Memo transport could never be sent.
 *
 * The SPL Record program (`recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5`) is a
 * generic data account: the authority writes bytes at an offset, readers get
 * the whole account in one `getAccountInfo`. Measured executable on devnet and
 * mainnet on 06.12.2026 (BPF upgradeable loader), control probes on Memo and
 * Squads v4. Layout and instructions from solana-program/record, main branch:
 * header = version u8 + authority 32 bytes (WRITABLE_START_INDEX 33);
 * Initialize = [0]; Write = [1, offset u64 LE, len u32 LE, data];
 * Reallocate = [4, data_length u64 LE], data_length excludes the header.
 *
 * The record account is derived from the sync account with
 * `createAccountWithSeed`, so it needs no key of its own.
 *
 * Payload inside the record (after the 33-byte header):
 *   magic "KMS1" (4) | length u32 LE (4) | sha256(body) (32) | body
 * The body is written first, the 40-byte head last. A reader that sees a
 * half-written record finds a hash mismatch and ignores it; the next change
 * event brings the finished state.
 */

import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2';

export const SPL_RECORD_PROGRAM_ID = new PublicKey('recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5');
export const RECORD_HEADER_SIZE = 33;
export const RECORD_SEED = 'keymesh/state/v1';
const MAGIC = new TextEncoder().encode('KMS1');
export const PAYLOAD_HEAD_SIZE = 40;
/** Solana's limit for one serialized transaction. */
export const MAX_TX_BYTES = 1232;
/** Bytes of blob per Write transaction; leaves room for keys, signature, blockhash. */
export const WRITE_CHUNK = 900;
/** The runtime lets one instruction grow an account by at most 10 KiB. */
const MAX_REALLOC_STEP = 10_240;

/**
 * Address of the record: what `SystemProgram.createAccountWithSeed` creates,
 * sha256(base || seed || owner program), the same as `PublicKey.createWithSeed`
 * (a test compares both) but synchronous.
 */
export function recordAddress(syncAccount: PublicKey): PublicKey {
  const seed = new TextEncoder().encode(RECORD_SEED);
  const buf = new Uint8Array(32 + seed.length + 32);
  buf.set(syncAccount.toBytes(), 0);
  buf.set(seed, 32);
  buf.set(SPL_RECORD_PROGRAM_ID.toBytes(), 32 + seed.length);
  return new PublicKey(sha256(buf));
}

/** Head + body as stored after the record header. */
export function encodePayload(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(PAYLOAD_HEAD_SIZE + body.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(sha256(body), 8);
  out.set(body, PAYLOAD_HEAD_SIZE);
  return out;
}

/**
 * Body from the raw record account data, or null if the record is empty,
 * not ours, or half written (length out of range or hash mismatch).
 */
export function decodeRecord(accountData: Uint8Array): Uint8Array | null {
  const data = accountData.subarray(RECORD_HEADER_SIZE);
  if (data.length < PAYLOAD_HEAD_SIZE) return null;
  for (let i = 0; i < 4; i++) if (data[i] !== MAGIC[i]) return null;
  const len = new DataView(data.buffer, data.byteOffset).getUint32(4, true);
  if (PAYLOAD_HEAD_SIZE + len > data.length) return null;
  const body = data.subarray(PAYLOAD_HEAD_SIZE, PAYLOAD_HEAD_SIZE + len);
  const want = data.subarray(8, 40);
  const got = sha256(body);
  for (let i = 0; i < 32; i++) if (got[i] !== want[i]) return null;
  return body;
}

function u64le(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

export function initializeIx(record: PublicKey, authority: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: SPL_RECORD_PROGRAM_ID,
    keys: [
      { pubkey: record, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0]),
  });
}

export function writeIx(
  record: PublicKey,
  authority: PublicKey,
  offset: number,
  data: Uint8Array,
): TransactionInstruction {
  const buf = new Uint8Array(13 + data.length);
  buf[0] = 1;
  buf.set(u64le(offset), 1);
  new DataView(buf.buffer).setUint32(9, data.length, true);
  buf.set(data, 13);
  return new TransactionInstruction({
    programId: SPL_RECORD_PROGRAM_ID,
    keys: [
      { pubkey: record, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(buf),
  });
}

export function reallocateIx(
  record: PublicKey,
  authority: PublicKey,
  dataLength: number,
): TransactionInstruction {
  const buf = new Uint8Array(9);
  buf[0] = 4;
  buf.set(u64le(dataLength), 1);
  return new TransactionInstruction({
    programId: SPL_RECORD_PROGRAM_ID,
    keys: [
      { pubkey: record, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(buf),
  });
}

/** Close the record and send its rent to `receiver`. */
export function closeIx(
  record: PublicKey,
  authority: PublicKey,
  receiver: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: SPL_RECORD_PROGRAM_ID,
    keys: [
      { pubkey: record, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([3]),
  });
}

/** One instruction list per transaction, in send order. */
export interface RecordPlan {
  record: PublicKey;
  /** Payload capacity (bytes after the record header) once the plan has run. */
  capacity: number;
  /** Lamports the record must hold for `capacity`; the caller tops up the difference. */
  transactions: TransactionInstruction[][];
}

/**
 * Plan the transactions that store `body`:
 *   - create + initialize the record if it does not exist (`currentCapacity` null),
 *   - grow it in 10 KiB steps if the payload does not fit,
 *   - write the body in chunks, then the head last.
 * Rent top-ups are added by the caller (it knows the balance); see
 * `SolanaStateSync`.
 */
export function planRecordWrite(opts: {
  syncAccount: PublicKey;
  record: PublicKey;
  body: Uint8Array;
  currentCapacity: number | null;
  createLamports?: number;
}): RecordPlan {
  const { syncAccount, record, body } = opts;
  const payload = encodePayload(body);
  const txs: TransactionInstruction[][] = [];
  let capacity = opts.currentCapacity ?? 0;

  if (opts.currentCapacity === null) {
    capacity = Math.min(payload.length, MAX_REALLOC_STEP);
    txs.push([
      SystemProgram.createAccountWithSeed({
        fromPubkey: syncAccount,
        basePubkey: syncAccount,
        seed: RECORD_SEED,
        newAccountPubkey: record,
        lamports: opts.createLamports ?? 0,
        space: RECORD_HEADER_SIZE + capacity,
        programId: SPL_RECORD_PROGRAM_ID,
      }),
      initializeIx(record, syncAccount),
    ]);
  }
  while (capacity < payload.length) {
    capacity = Math.min(payload.length, capacity + MAX_REALLOC_STEP);
    txs.push([reallocateIx(record, syncAccount, capacity)]);
  }
  for (let off = PAYLOAD_HEAD_SIZE; off < payload.length; off += WRITE_CHUNK) {
    txs.push([writeIx(record, syncAccount, off, payload.subarray(off, off + WRITE_CHUNK))]);
  }
  txs.push([writeIx(record, syncAccount, 0, payload.subarray(0, PAYLOAD_HEAD_SIZE))]);
  return { record, capacity, transactions: txs };
}

/** Serialized size of a transaction with these instructions, signed by `payer` alone. */
export function serializedSize(payer: PublicKey, ixs: TransactionInstruction[]): number {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  return tx.serialize().length;
}
