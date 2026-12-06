/**
 * End-to-end run of the Squads v4 treasury flow on Solana DEVNET:
 *   create 2-of-3 multisig → fund vault → propose transfer → approve ×2 → execute
 *
 * Every key is generated in memory for this run and discarded at exit. No key
 * is written to disk. Funding comes either from a devnet wallet you already
 * hold (FUNDER_KEYPAIR = path to its JSON secret-key file, read once, never
 * copied or printed) or from ONE devnet airdrop (at most one retry). As of
 * December 2026 the public devnet RPC answers airdrops with HTTP 410 ("faucet
 * closed"), so use FUNDER_KEYPAIR. Leftover SOL goes back to the funder.
 *
 * Run from packages/sdk:  npm run demo:devnet
 *                         FUNDER_KEYPAIR=/path/to/devnet-wallet.json npm run demo:devnet
 */

import { readFileSync } from 'node:fs';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { SquadsMultisigAdapter, keypairSigner, SQUADS_V4_PROGRAM_ID } from '../src/squads-adapter';
import { approveWithAttestation, verifyOnChainApprovalQuorum } from '../src/approval-attestation';
import { generateMlDsaKeypair, toHex } from '../src/pq-crypto';
import type { ApprovalRecord, Member } from '../src/treasury';

const DEVNET_RPC = 'https://api.devnet.solana.com';

async function airdropOnce(conn: Connection, to: PublicKey, lamports: number): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const sig = await conn.requestAirdrop(to, lamports);
      const bh = await conn.getLatestBlockhash('confirmed');
      await conn.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
      console.log(`airdrop ok: ${sig}`);
      return true;
    } catch (err) {
      console.log(`airdrop attempt ${attempt} failed: ${String(err).slice(0, 200)}`);
    }
  }
  return false;
}

async function transfer(conn: Connection, from: Keypair, to: PublicKey, lamports: number) {
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports }),
  );
  return sendAndConfirmTransaction(conn, tx, [from], { commitment: 'confirmed' });
}

async function main(): Promise<void> {
  const conn = new Connection(DEVNET_RPC, 'confirmed');
  const genesis = await conn.getGenesisHash();
  // Devnet genesis hash; refuse to run anywhere else.
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error(`not devnet (genesis ${genesis}); refusing to run`);
  }
  const program = await conn.getAccountInfo(new PublicKey(SQUADS_V4_PROGRAM_ID));
  if (!program?.executable) throw new Error('Squads v4 program not found on devnet');

  const people = ['alice', 'bob', 'carol'].map((name) => ({
    name,
    sol: Keypair.generate(),
    pq: generateMlDsaKeypair(),
  }));
  const demoTimeLock = Number(process.env.DEMO_TIME_LOCK_SECONDS ?? 0);
  const [alice, bob, carol] = people as [
    (typeof people)[0],
    (typeof people)[0],
    (typeof people)[0],
  ];
  const recipient = Keypair.generate().publicKey;

  const funderPath = process.env.FUNDER_KEYPAIR;
  const funder = funderPath
    ? Keypair.fromSecretKey(
        Uint8Array.from(JSON.parse(readFileSync(funderPath, 'utf8')) as number[]),
      )
    : null;
  if (funder) {
    console.log('funder     ', funder.publicKey.toBase58());
    console.log(
      'fund alice ',
      await transfer(conn, funder, alice.sol.publicKey, 0.15 * LAMPORTS_PER_SOL),
    );
  } else if (!(await airdropOnce(conn, alice.sol.publicKey, 1 * LAMPORTS_PER_SOL))) {
    console.log(
      'SKIPPED: devnet airdrop refused (faucet closed or rate-limited). Nothing else was sent.',
    );
    process.exitCode = 2;
    return;
  }
  console.log(
    'fund bob   ',
    await transfer(conn, alice.sol, bob.sol.publicKey, 0.05 * LAMPORTS_PER_SOL),
  );
  console.log(
    'fund carol ',
    await transfer(conn, alice.sol, carol.sol.publicKey, 0.05 * LAMPORTS_PER_SOL),
  );

  const adapterFor = (kp: Keypair, multisigAddress?: string) =>
    new SquadsMultisigAdapter({
      connection: conn,
      chainId: 'solana-devnet',
      signer: keypairSigner(kp),
      multisigAddress,
    });

  const created = await adapterFor(alice.sol).createMultisig({
    members: people.map((p) => p.sol.publicKey.toBase58()),
    threshold: 2,
    // 0 executes right after approval. Real treasuries keep the default delay;
    // DEMO_TIME_LOCK_SECONDS shows the lock on devnet.
    timeLockSeconds: demoTimeLock,
  });
  console.log('create     ', created.signature);
  console.log('multisig   ', created.multisigAddress);
  console.log('vault      ', created.vaultAddress);

  console.log(
    'fund vault ',
    await transfer(conn, alice.sol, new PublicKey(created.vaultAddress), 0.02 * LAMPORTS_PER_SOL),
  );

  const a = adapterFor(alice.sol, created.multisigAddress);
  const proposed = await a.proposeTransfer(recipient.toBase58(), BigInt(0.01 * LAMPORTS_PER_SOL));
  console.log('propose    ', proposed.signature, `(tx index ${proposed.transactionIndex})`);

  const records: ApprovalRecord[] = [];
  for (const p of [alice, bob]) {
    const rec = await approveWithAttestation(
      adapterFor(p.sol, created.multisigAddress),
      proposed.transactionIndex,
      {
        solanaPubkey: p.sol.publicKey.toBase58(),
        pqPublicKey: toHex(p.pq.publicKey),
        pqSecretKey: toHex(p.pq.secretKey),
      },
      toHex(proposed.instructionHash),
    );
    records.push(rec);
    console.log(`approve ${p.name.padEnd(5)}`, rec.signature);
  }

  const registry: Member[] = people.map((p) => ({
    solanaPubkey: p.sol.publicKey.toBase58(),
    label: p.name,
    pqPublicKey: toHex(p.pq.publicKey),
    joinedAt: Date.now(),
  }));
  const quorum = await verifyOnChainApprovalQuorum(a, proposed.transactionIndex, records, registry);
  console.log(`ML-DSA quorum: ${quorum.attested.length} of ${quorum.threshold}, met=${quorum.met}`);
  const info = await a.proposalInfo(proposed.transactionIndex);
  console.log(`on-chain proposal: ${info.status}, ${info.approvals.length} approvals`);

  const executor = adapterFor(carol.sol, created.multisigAddress);
  if (demoTimeLock > 0 && info.approvedAt !== undefined) {
    try {
      await executor.execute(proposed.transactionIndex);
      throw new Error('execute succeeded inside the time lock');
    } catch (err) {
      if (!String(err).includes('time-locked')) throw err;
      console.log('early exec ', String(err));
    }
    const waitMs = (info.approvedAt + demoTimeLock) * 1000 - Date.now() + 5_000;
    console.log(`waiting ${Math.ceil(waitMs / 1000)} s for the time lock`);
    await new Promise((r) => setTimeout(r, Math.max(0, waitMs)));
  }
  const exec = await executor.execute(proposed.transactionIndex);
  console.log('execute    ', exec);
  console.log('recipient balance (lamports):', await conn.getBalance(recipient, 'confirmed'));

  if (funder) {
    // Return what is left in the three throwaway wallets (minus the fee).
    for (const p of people) {
      const bal = await conn.getBalance(p.sol.publicKey, 'confirmed');
      const back = bal - 5000;
      if (back > 0) {
        console.log(
          `refund ${p.name.padEnd(5)}`,
          await transfer(conn, p.sol, funder.publicKey, back),
        );
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
