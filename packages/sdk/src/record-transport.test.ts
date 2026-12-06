// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Keypair } from '@solana/web3.js';
import {
  MAX_TX_BYTES,
  PAYLOAD_HEAD_SIZE,
  RECORD_HEADER_SIZE,
  decodeRecord,
  encodePayload,
  planRecordWrite,
  recordAddress,
  serializedSize,
} from './record-transport';

const asRecord = (payload: Uint8Array) => {
  const data = new Uint8Array(RECORD_HEADER_SIZE + payload.length);
  data[0] = 1;
  data.set(payload, RECORD_HEADER_SIZE);
  return data;
};

describe('record payload', () => {
  it('round-trips a body', () => {
    const body = crypto.getRandomValues(new Uint8Array(5000));
    expect(decodeRecord(asRecord(encodePayload(body)))).toEqual(body);
  });

  it('ignores a half-written record: new body under the old head', () => {
    const oldPayload = encodePayload(new TextEncoder().encode('old state'));
    const newPayload = encodePayload(new TextEncoder().encode('new state!'));
    const torn = new Uint8Array(newPayload);
    torn.set(oldPayload.subarray(0, PAYLOAD_HEAD_SIZE), 0);
    expect(decodeRecord(asRecord(torn))).toBeNull();
  });

  it('ignores an empty or foreign record', () => {
    expect(decodeRecord(new Uint8Array(RECORD_HEADER_SIZE + 100))).toBeNull();
    expect(decodeRecord(new Uint8Array(10))).toBeNull();
  });
});

describe('recordAddress', () => {
  it('matches what web3.js derives for createAccountWithSeed', async () => {
    const { PublicKey } = await import('@solana/web3.js');
    const { SPL_RECORD_PROGRAM_ID, RECORD_SEED } = await import('./record-transport');
    const sync = Keypair.generate().publicKey;
    const expected = await PublicKey.createWithSeed(sync, RECORD_SEED, SPL_RECORD_PROGRAM_ID);
    expect(recordAddress(sync).toBase58()).toBe(expected.toBase58());
  });
});

describe('planRecordWrite', () => {
  it('fits every transaction into 1232 bytes and writes the head last, for 60 KB', async () => {
    const sync = Keypair.generate().publicKey;
    const record = await recordAddress(sync);
    const body = crypto.getRandomValues(new Uint8Array(60_000));
    const plan = planRecordWrite({ syncAccount: sync, record, body, currentCapacity: null });
    expect(plan.capacity).toBe(PAYLOAD_HEAD_SIZE + body.length);
    for (const ixs of plan.transactions) {
      expect(serializedSize(sync, ixs)).toBeLessThanOrEqual(MAX_TX_BYTES);
    }
    const last = plan.transactions.at(-1)![0];
    expect(last.data[0]).toBe(1); // Write
    expect(last.data.readBigUInt64LE(1)).toBe(0n); // offset 0: the head
  });

  it('grows an existing record in steps of at most 10 KiB', async () => {
    const sync = Keypair.generate().publicKey;
    const record = await recordAddress(sync);
    const body = new Uint8Array(30_000);
    const plan = planRecordWrite({ syncAccount: sync, record, body, currentCapacity: 1_000 });
    const sizes = plan.transactions
      .filter((t) => t[0].data[0] === 4)
      .map((t) => Number(t[0].data.readBigUInt64LE(1)));
    expect(sizes.at(-1)).toBe(PAYLOAD_HEAD_SIZE + body.length);
    let prev = 1_000;
    for (const n of sizes) {
      expect(n - prev).toBeLessThanOrEqual(10_240);
      prev = n;
    }
  });

  it('writes every body byte exactly once', async () => {
    const sync = Keypair.generate().publicKey;
    const record = await recordAddress(sync);
    const body = crypto.getRandomValues(new Uint8Array(7_777));
    const plan = planRecordWrite({ syncAccount: sync, record, body, currentCapacity: 100_000 });
    const image = new Uint8Array(PAYLOAD_HEAD_SIZE + body.length);
    for (const [ix] of plan.transactions) {
      const off = Number(ix.data.readBigUInt64LE(1));
      const len = ix.data.readUInt32LE(9);
      image.set(ix.data.subarray(13, 13 + len), off);
    }
    expect(decodeRecord(asRecord(image))).toEqual(body);
  });
});
