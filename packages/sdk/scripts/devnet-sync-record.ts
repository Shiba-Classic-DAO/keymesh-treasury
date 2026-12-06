/**
 * Devnet measurement of the encrypted state sync over an SPL Record account.
 *
 * Builds a realistic state (3 members with ML-DSA and ML-KEM keys, 5 proposals
 * with 2 ML-DSA-signed approvals each), publishes it with SolanaStateSync,
 * reads it back with a second SolanaStateSync that trusts the original state,
 * then publishes a newer state (in-place overwrite) and reads that back too.
 * At the end the record is closed and every lamport goes back to the funder.
 *
 * Devnet only (genesis hash check). The throwaway sync key is written to the
 * OS temp folder for the run, so a crashed run can still be cleaned up:
 *   FUNDER_KEYPAIR=/path/to/devnet-wallet.json npx tsx scripts/devnet-sync-record.ts
 *   FUNDER_KEYPAIR=… npx tsx scripts/devnet-sync-record.ts --cleanup <temp key file>
 * The file is deleted after a successful cleanup. Requests are paced to stay
 * under the public devnet RPC's rate limit.
 */
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { SPL_RECORD_PROGRAM_ID, closeIx, recordAddress } from '../src/record-transport';
import { SolanaStateSync, verifyRemoteState } from '../src/state-sync';
import {
  fromHex,
  generateMlDsaKeypair,
  generateMlKemKeypair,
  mlDsaSign,
  toHex,
} from '../src/pq-crypto';
import {
  addProposal,
  createInitialTreasuryState,
  recordApproval,
  type Member,
  type TreasuryState,
} from '../src/treasury';

const DEVNET_RPC = 'https://api.devnet.solana.com';

/** A fetch that waits between requests: the public devnet RPC answers bursts with 429. */
function pacedFetch(gapMs: number): typeof fetch {
  let next = 0;
  return async (input, init) => {
    const now = Date.now();
    const wait = Math.max(0, next - now);
    next = Math.max(now, next) + gapMs;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    return fetch(input, init);
  };
}

async function main(): Promise<void> {
  const conn = new Connection(DEVNET_RPC, { commitment: 'confirmed', fetch: pacedFetch(250) });
  if ((await conn.getGenesisHash()) !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error('not devnet; refusing to run');
  }
  const program = await conn.getAccountInfo(SPL_RECORD_PROGRAM_ID);
  if (!program?.executable) throw new Error('SPL Record program not executable on devnet');

  const funderPath = process.env.FUNDER_KEYPAIR;
  if (!funderPath) throw new Error('FUNDER_KEYPAIR is required (devnet faucet is closed)');
  const funder = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(funderPath, 'utf8')) as number[]),
  );
  const startBalance = await conn.getBalance(funder.publicKey);

  const cleanupIdx = process.argv.indexOf('--cleanup');
  if (cleanupIdx !== -1) {
    const file = process.argv[cleanupIdx + 1];
    const old = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, 'utf8'))));
    await cleanup(conn, old, recordAddress(old.publicKey), funder);
    unlinkSync(file);
    console.log('cleaned up', old.publicKey.toBase58());
    return;
  }

  const sync = Keypair.generate();
  const record = recordAddress(sync.publicKey);
  const keyFile = join(tmpdir(), `keymesh-sync-${sync.publicKey.toBase58()}.json`);
  writeFileSync(keyFile, JSON.stringify(Array.from(sync.secretKey)));
  console.log('key file    ', keyFile, '(for --cleanup if this run crashes)');
  console.log('sync account', sync.publicKey.toBase58());
  console.log('record      ', record.toBase58());

  const people = ['alice', 'bob', 'carol'].map((label) => {
    const pq = generateMlDsaKeypair();
    const member: Member = {
      solanaPubkey: Keypair.generate().publicKey.toBase58(),
      label,
      pqPublicKey: toHex(pq.publicKey),
      kemPublicKey: toHex(generateMlKemKeypair().publicKey),
      joinedAt: Date.now(),
    };
    return { pq, member };
  });
  const [alice, bob] = people as [(typeof people)[0], (typeof people)[0]];
  let state: TreasuryState = createInitialTreasuryState(
    {
      multisigAddress: Keypair.generate().publicKey.toBase58(),
      createKey: Keypair.generate().publicKey.toBase58(),
      vaultIndex: 0,
      solanaAddress: Keypair.generate().publicKey.toBase58(),
      programId: Keypair.generate().publicKey.toBase58(),
      network: 'solana-devnet',
      createdAt: Date.now(),
      syncAccountPubkey: sync.publicKey.toBase58(),
      syncAccountSecretKey: bs58.encode(sync.secretKey),
    },
    alice.member,
    2,
    people.slice(1).map((p) => p.member),
  );
  for (let i = 0; i < 5; i++) {
    const id = `p${i}`;
    state = addProposal(state, {
      proposalId: id,
      treasuryAddress: state.wallet.solanaAddress,
      multisigAddress: state.wallet.multisigAddress,
      transactionIndex: String(i + 1),
      instructionHash: toHex(crypto.getRandomValues(new Uint8Array(32))),
      description: `Transfer ${i + 1} SOL`,
      threshold: 2,
      totalMembers: 3,
      proposedBy: alice.member.solanaPubkey,
      proposedAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
    });
    for (const p of [alice, bob]) {
      state = recordApproval(state, id, {
        memberPubkey: p.member.solanaPubkey,
        signature: bs58.encode(crypto.getRandomValues(new Uint8Array(64))),
        signedAt: Date.now(),
        pqPublicKey: p.member.pqPublicKey,
        pqSignature: toHex(mlDsaSign(p.pq.secretKey, crypto.getRandomValues(new Uint8Array(32)))),
      });
    }
  }
  const trusted = state;

  const blobChars = JSON.stringify(
    await (
      await import('../src/state-sync')
    ).createEncryptedBlob(state, alice.pq.secretKey, alice.pq.publicKey),
  ).length;
  const rentNeed = await conn.getMinimumBalanceForRentExemption(33 + 40 + blobChars);
  const fund = rentNeed + 0.05 * LAMPORTS_PER_SOL;
  console.log('blob         ', blobChars, 'bytes; rent', rentNeed / 1e9, 'SOL');
  if (startBalance < fund + 0.01 * LAMPORTS_PER_SOL) {
    throw new Error(`funder holds ${startBalance / 1e9} SOL, needs ${fund / 1e9}; nothing sent`);
  }
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: sync.publicKey,
        lamports: fund,
      }),
    ),
    [funder],
    { commitment: 'confirmed' },
  );
  try {
    const publisher = new SolanaStateSync({
      rpcUrl: DEVNET_RPC,
      syncAccountPubkey: sync.publicKey.toBase58(),
      syncAccountSecretKey: bs58.encode(sync.secretKey),
      syncKey: state.syncKey,
      getTrustedState: () => trusted,
      connection: conn,
    });

    const t0 = Date.now();
    await publisher.publish(state, alice.pq.secretKey, alice.pq.publicKey);
    const t1 = Date.now();
    const info1 = await conn.getAccountInfo(record, 'confirmed');
    const sigs1 = await conn.getSignaturesForAddress(record, { limit: 1000 });
    console.log('publish #1   ', `${t1 - t0} ms, ${sigs1.length} transactions`);
    console.log(
      'record size  ',
      info1?.data.length,
      'bytes, rent',
      (info1?.lamports ?? 0) / 1e9,
      'SOL',
    );

    const reader = new SolanaStateSync({
      rpcUrl: DEVNET_RPC,
      syncAccountPubkey: sync.publicKey.toBase58(),
      syncAccountSecretKey: bs58.encode(sync.secretKey),
      syncKey: state.syncKey,
      getTrustedState: () => trusted,
      connection: conn,
    });
    const blob1 = await reader.fetchLatestBlob();
    if (!blob1) throw new Error('read-back #1: no valid blob in the record');
    const read1 = await verifyRemoteState(blob1, fromHex(state.syncKey), trusted);
    console.log('read-back #1 ', `verified, ${Object.keys(read1.proposals).length} proposals`);

    // In-place overwrite with a newer, smaller state signed by bob.
    const smaller: TreasuryState = { ...state, proposals: {}, updatedAt: Date.now() + 1 };
    await publisher.publish(smaller, bob.pq.secretKey, bob.pq.publicKey);
    const blob2 = await reader.fetchLatestBlob();
    if (!blob2) throw new Error('read-back #2: no valid blob in the record');
    const read2 = await verifyRemoteState(blob2, fromHex(state.syncKey), trusted);
    if (read2.updatedAt !== smaller.updatedAt) throw new Error('read-back #2: stale state');
    console.log('read-back #2 ', 'verified, overwrite in place');
  } finally {
    await cleanup(conn, sync, record, funder);
    unlinkSync(keyFile);
    const endBalance = await conn.getBalance(funder.publicKey);
    console.log('cost         ', (startBalance - endBalance) / 1e9, 'SOL (fees only)');
  }
}

/** Close the record (if any) and return every lamport of the sync account to the funder. */
async function cleanup(conn: Connection, sync: Keypair, record: PublicKey, funder: Keypair) {
  if (await conn.getAccountInfo(record, 'confirmed')) {
    const bh = await conn.getLatestBlockhash('confirmed');
    const closeTx = new Transaction({ feePayer: sync.publicKey, ...bh }).add(
      closeIx(record, sync.publicKey, funder.publicKey),
    );
    console.log('close        ', await sendAndConfirmTransaction(conn, closeTx, [sync]));
  }
  const rest = await conn.getBalance(sync.publicKey, 'confirmed');
  if (rest > 5000) {
    await sendAndConfirmTransaction(
      conn,
      new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: sync.publicKey,
          toPubkey: funder.publicKey,
          lamports: rest - 5000,
        }),
      ),
      [sync],
    );
  }
  if ((await conn.getAccountInfo(record, 'confirmed')) !== null)
    throw new Error('record still open');
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
