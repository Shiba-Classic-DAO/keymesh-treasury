// @vitest-environment node
//
// Tests for the Squads v4 adapter. The real @sqds/multisig builders and
// account decoders run; the Solana connection is an in-memory fake, so no
// network is touched. The fake does not execute the program: tests write the
// accounts the program would write.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as multisig from '@sqds/multisig';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type AccountInfo,
  type Connection,
} from '@solana/web3.js';
import bs58 from 'bs58';
import {
  DEFAULT_TIME_LOCK_SECONDS,
  MAX_TIME_LOCK_SECONDS,
  SquadsMultisigAdapter,
  SQUADS_V4_PROGRAM_ID,
  instructionHashForTransactionMessage,
  instructionHashOf,
  keypairSigner,
  type VaultMessageLike,
} from './squads-adapter';

const PROGRAM_ID = new PublicKey(SQUADS_V4_PROGRAM_ID);
const { Permissions, Permission } = multisig.types;

class FakeChain {
  readonly accounts = new Map<string, AccountInfo<Buffer>>();
  readonly sent: VersionedTransaction[] = [];
  readonly connection: Connection;
  readonly getAccountInfo = vi.fn(
    async (pk: PublicKey) => this.accounts.get(pk.toBase58()) ?? null,
  );
  readonly sendRawTransaction = vi.fn(async (raw: Uint8Array) => {
    const tx = VersionedTransaction.deserialize(raw);
    this.sent.push(tx);
    return bs58.encode(tx.signatures[0]!);
  });

  constructor() {
    this.connection = {
      getAccountInfo: this.getAccountInfo,
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 1000,
      })),
      sendRawTransaction: this.sendRawTransaction,
      confirmTransaction: vi.fn(async () => ({ context: { slot: 1 }, value: { err: null } })),
    } as unknown as Connection;
  }

  put(address: PublicKey, data: Buffer): void {
    this.accounts.set(address.toBase58(), {
      data,
      executable: false,
      lamports: 1_000_000,
      owner: PROGRAM_ID,
      rentEpoch: 0,
    });
  }
}

function putProgramConfig(chain: FakeChain, treasury: PublicKey): void {
  const [pda] = multisig.getProgramConfigPda({});
  const [data] = multisig.accounts.ProgramConfig.fromArgs({
    authority: Keypair.generate().publicKey,
    multisigCreationFee: 0,
    treasury,
    reserved: new Array(64).fill(0),
  }).serialize();
  chain.put(pda, data);
}

function putMultisig(
  chain: FakeChain,
  multisigPda: PublicKey,
  members: { key: PublicKey; permissions: multisig.types.Permissions }[],
  threshold: number,
  transactionIndex = 0,
  timeLock = 0,
): void {
  const [data] = multisig.accounts.Multisig.fromArgs({
    createKey: Keypair.generate().publicKey,
    configAuthority: PublicKey.default,
    threshold,
    timeLock,
    transactionIndex,
    staleTransactionIndex: 0,
    rentCollector: null,
    bump: 255,
    members,
  }).serialize();
  chain.put(multisigPda, data);
}

function putProposal(
  chain: FakeChain,
  multisigPda: PublicKey,
  index: bigint,
  kind: 'Active' | 'Approved',
  approved: PublicKey[],
  timestamp = 0,
): void {
  const [pda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const [data] = multisig.accounts.Proposal.fromArgs({
    multisig: multisigPda,
    transactionIndex: Number(index),
    status: { __kind: kind, timestamp },
    bump: 255,
    approved,
    rejected: [],
    cancelled: [],
  }).serialize();
  chain.put(pda, data);
}

/** What the program stores for a vault transaction, built from the proposer's message. */
function decodedMessage(message: TransactionMessage, vaultPda: PublicKey): VaultMessageLike {
  const bytes = multisig.utils.transactionMessageToMultisigTransactionMessageBytes({
    message,
    vaultPda,
  });
  return multisig.types.transactionMessageBeet.deserialize(Buffer.from(bytes))[0];
}

function putVaultTransaction(
  chain: FakeChain,
  multisigPda: PublicKey,
  index: bigint,
  creator: PublicKey,
  message: VaultMessageLike,
): void {
  const [pda] = multisig.getTransactionPda({ multisigPda, index });
  const [data] = multisig.accounts.VaultTransaction.fromArgs({
    multisig: multisigPda,
    creator,
    index: Number(index),
    bump: 255,
    vaultIndex: 0,
    vaultBump: 255,
    ephemeralSignerBumps: new Uint8Array(),
    message: {
      ...message,
      instructions: message.instructions.map((ix) => ({
        programIdIndex: ix.programIdIndex,
        accountIndexes: Uint8Array.from(ix.accountIndexes),
        data: Uint8Array.from(ix.data),
      })),
      addressTableLookups: message.addressTableLookups.map((l) => ({
        accountKey: l.accountKey,
        writableIndexes: Uint8Array.from(l.writableIndexes),
        readonlyIndexes: Uint8Array.from(l.readonlyIndexes),
      })),
    },
  }).serialize();
  chain.put(pda, data);
}

function signedBy(tx: VersionedTransaction, key: PublicKey): boolean {
  const n = tx.message.header.numRequiredSignatures;
  const idx = tx.message.staticAccountKeys.slice(0, n).findIndex((k) => k.equals(key));
  return idx >= 0 && tx.signatures[idx]!.some((b) => b !== 0);
}

/** Time lock field of the multisigCreateV2 instruction in a sent transaction. */
function sentTimeLock(tx: VersionedTransaction): number {
  const keys = tx.message.staticAccountKeys;
  const ix = tx.message.compiledInstructions.find((i) =>
    keys[i.programIdIndex]!.equals(PROGRAM_ID),
  );
  if (!ix) throw new Error('no Squads instruction in the transaction');
  const [decoded] = multisig.generated.multisigCreateV2Struct.deserialize(Buffer.from(ix.data));
  expect(decoded.instructionDiscriminator).toEqual(
    multisig.generated.multisigCreateV2InstructionDiscriminator,
  );
  return decoded.args.timeLock;
}

function squadsIxCount(tx: VersionedTransaction): number {
  const keys = tx.message.staticAccountKeys;
  return tx.message.compiledInstructions.filter((ix) => keys[ix.programIdIndex]!.equals(PROGRAM_ID))
    .length;
}

describe('SquadsMultisigAdapter.createMultisig', () => {
  let chain: FakeChain;
  const creator = Keypair.generate();
  const members = [creator.publicKey, Keypair.generate().publicKey, Keypair.generate().publicKey];
  const feeTreasury = Keypair.generate().publicKey;

  beforeEach(() => {
    chain = new FakeChain();
    putProgramConfig(chain, feeTreasury);
  });

  it('creates a 2-of-3 multisig and returns the vault PDA as treasury address', async () => {
    const adapter = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(creator),
    });
    const res = await adapter.createMultisig({
      members: members.map((m) => m.toBase58()),
      threshold: 2,
    });

    expect(chain.sent).toHaveLength(1);
    const tx = chain.sent[0]!;
    const [expectedMs] = multisig.getMultisigPda({ createKey: new PublicKey(res.createKey) });
    const [expectedVault] = multisig.getVaultPda({ multisigPda: expectedMs, index: 0 });
    expect(res.multisigAddress).toBe(expectedMs.toBase58());
    expect(res.vaultAddress).toBe(expectedVault.toBase58());
    expect(res.programId).toBe(SQUADS_V4_PROGRAM_ID);
    expect(signedBy(tx, creator.publicKey)).toBe(true);
    expect(signedBy(tx, new PublicKey(res.createKey))).toBe(true);
    expect(squadsIxCount(tx)).toBe(1);
    // the fee treasury comes from the on-chain ProgramConfig account
    expect(tx.message.staticAccountKeys.some((k) => k.equals(feeTreasury))).toBe(true);
    expect(adapter.vaultAddress()).toBe(res.vaultAddress);
  });

  it.each([
    [{ members: [], threshold: 1 }, /at least one member/],
    [{ members: ['dup', 'dup'], threshold: 1 }, /duplicate member/],
    [{ members: [creator.publicKey.toBase58()], threshold: 2 }, /exceeds member count/],
    [{ members: [creator.publicKey.toBase58()], threshold: 0 }, /positive integer/],
    [{ members: ['not-a-key'], threshold: 1 }, /./],
  ])('rejects an invalid configuration %#', async (config, msg) => {
    const adapter = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(creator),
    });
    await expect(adapter.createMultisig(config)).rejects.toThrow(msg);
    expect(chain.sent).toHaveLength(0);
  });

  it('sends the default one-day time lock when no time lock is given', async () => {
    const adapter = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(creator),
    });
    await adapter.createMultisig({ members: members.map((m) => m.toBase58()), threshold: 2 });
    expect(sentTimeLock(chain.sent[0]!)).toBe(86_400);
    expect(DEFAULT_TIME_LOCK_SECONDS).toBe(86_400);
  });

  it.each([0, 3600])('sends an explicit time lock of %i seconds', async (timeLockSeconds) => {
    const adapter = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(creator),
    });
    await adapter.createMultisig({
      members: members.map((m) => m.toBase58()),
      threshold: 2,
      timeLockSeconds,
    });
    expect(sentTimeLock(chain.sent[0]!)).toBe(timeLockSeconds);
  });

  it.each([-1, 1.5, MAX_TIME_LOCK_SECONDS + 1])(
    'rejects the time lock %s and sends nothing',
    async (timeLockSeconds) => {
      const adapter = new SquadsMultisigAdapter({
        connection: chain.connection,
        chainId: 'solana-devnet',
        signer: keypairSigner(creator),
      });
      await expect(
        adapter.createMultisig({
          members: members.map((m) => m.toBase58()),
          threshold: 2,
          timeLockSeconds,
        }),
      ).rejects.toThrow('timeLockSeconds must be an integer between 0 and 7776000');
      expect(chain.sent).toHaveLength(0);
    },
  );

  it('keeps the treasury address stable: the vault PDA depends only on multisig and index', () => {
    const msPda = Keypair.generate().publicKey;
    const a = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(creator),
      multisigAddress: msPda.toBase58(),
    });
    const b = new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(Keypair.generate()),
      multisigAddress: msPda.toBase58(),
    });
    expect(a.vaultAddress()).toBe(b.vaultAddress());
    expect(a.vaultAddress()).toBe(
      multisig.getVaultPda({ multisigPda: msPda, index: 0 })[0].toBase58(),
    );
  });
});

describe('SquadsMultisigAdapter propose / approve / execute', () => {
  let chain: FakeChain;
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const carol = Keypair.generate();
  const outsider = Keypair.generate();
  const msPda = Keypair.generate().publicKey;
  const [vaultPda] = multisig.getVaultPda({ multisigPda: msPda, index: 0 });
  const recipient = Keypair.generate().publicKey;

  const adapterFor = (kp: Keypair) =>
    new SquadsMultisigAdapter({
      connection: chain.connection,
      chainId: 'solana-devnet',
      signer: keypairSigner(kp),
      multisigAddress: msPda.toBase58(),
    });

  beforeEach(() => {
    chain = new FakeChain();
    putMultisig(
      chain,
      msPda,
      [alice, bob, carol].map((k) => ({ key: k.publicKey, permissions: Permissions.all() })),
      2,
      4,
    );
  });

  it('reads members, voters and threshold from the on-chain account', async () => {
    const cfg = await adapterFor(alice).readConfig();
    expect(cfg.threshold).toBe(2);
    expect(cfg.members).toEqual([alice, bob, carol].map((k) => k.publicKey.toBase58()));
    expect(cfg.voters).toHaveLength(3);
    expect(cfg.transactionIndex).toBe(4n);
    expect(cfg.timeLockSeconds).toBe(0);
  });

  it('returns the on-chain time lock', async () => {
    putMultisig(
      chain,
      msPda,
      [alice, bob, carol].map((k) => ({ key: k.publicKey, permissions: Permissions.all() })),
      2,
      4,
      3600,
    );
    const cfg = await adapterFor(alice).readConfig();
    expect(cfg.timeLockSeconds).toBe(3600);
  });

  it('proposes a SOL transfer at the next on-chain transaction index in one transaction', async () => {
    const res = await adapterFor(alice).proposeTransfer(recipient.toBase58(), 1_000_000n);
    expect(res.transactionIndex).toBe(5n);
    expect(res.instructionHash).toHaveLength(32);

    const tx = chain.sent[0]!;
    expect(signedBy(tx, alice.publicKey)).toBe(true);
    expect(squadsIxCount(tx)).toBe(2); // vault_transaction_create + proposal_create
    const [txPda] = multisig.getTransactionPda({ multisigPda: msPda, index: 5n });
    const [proposalPda] = multisig.getProposalPda({ multisigPda: msPda, transactionIndex: 5n });
    const keys = tx.message.staticAccountKeys;
    expect(keys.some((k) => k.equals(txPda))).toBe(true);
    expect(keys.some((k) => k.equals(proposalPda))).toBe(true);
  });

  it('computes the same instruction hash locally and from the stored vault transaction', async () => {
    const message = new TransactionMessage({
      payerKey: vaultPda,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: vaultPda, toPubkey: recipient, lamports: 42n }),
      ],
    });
    const local = instructionHashForTransactionMessage(message, vaultPda);
    putVaultTransaction(chain, msPda, 5n, alice.publicKey, decodedMessage(message, vaultPda));
    const fromChain = await adapterFor(bob).instructionHash(5n);
    expect(Buffer.from(fromChain).toString('hex')).toBe(Buffer.from(local).toString('hex'));

    const other = new TransactionMessage({
      payerKey: vaultPda,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: vaultPda, toPubkey: recipient, lamports: 43n }),
      ],
    });
    expect(instructionHashOf(decodedMessage(other, vaultPda))).not.toEqual(local);
  });

  it('refuses to propose for a signer that is not an on-chain member', async () => {
    await expect(adapterFor(outsider).proposeTransfer(recipient.toBase58(), 1n)).rejects.toThrow(
      /not allowed to propose/,
    );
    expect(chain.sent).toHaveLength(0);
  });

  it('approves with the member wallet signature', async () => {
    await adapterFor(bob).approve(5n);
    const tx = chain.sent[0]!;
    expect(signedBy(tx, bob.publicKey)).toBe(true);
    expect(squadsIxCount(tx)).toBe(1);
  });

  it('refuses to approve for a member without vote permission', async () => {
    putMultisig(
      chain,
      msPda,
      [
        { key: alice.publicKey, permissions: Permissions.all() },
        { key: bob.publicKey, permissions: Permissions.fromPermissions([Permission.Initiate]) },
      ],
      1,
    );
    await expect(adapterFor(bob).approve(1n)).rejects.toThrow(/not allowed to vote/);
    expect(chain.sent).toHaveLength(0);
  });

  it('reports a missing proposal as none', async () => {
    const info = await adapterFor(alice).proposalInfo(9n);
    expect(info.status).toBe('none');
    expect(info.threshold).toBe(2);
  });

  it('returns approvedAt for an approved proposal and leaves it undefined for an active one', async () => {
    const approvedAt = Math.floor(Date.now() / 1000) - 60;
    putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, bob.publicKey], approvedAt);
    expect((await adapterFor(alice).proposalInfo(5n)).approvedAt).toBe(approvedAt);

    putProposal(chain, msPda, 6n, 'Active', [alice.publicKey], 0);
    expect((await adapterFor(alice).proposalInfo(6n)).approvedAt).toBeUndefined();
  });

  it('refuses to execute a proposal that is not approved on chain', async () => {
    putProposal(chain, msPda, 5n, 'Active', [alice.publicKey]);
    await expect(adapterFor(alice).execute(5n)).rejects.toThrow(/active, not approved/);
    expect(chain.sent).toHaveLength(0);
  });

  it('refuses to execute when fewer on-chain voters approved than the on-chain threshold', async () => {
    // status claims Approved, but only one current member is in the list
    putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, outsider.publicKey]);
    await expect(adapterFor(alice).execute(5n)).rejects.toThrow(/only 1 of 2/);
    expect(chain.sent).toHaveLength(0);
  });

  it('executes an approved proposal; the transfer moves funds out of the vault', async () => {
    const message = new TransactionMessage({
      payerKey: vaultPda,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: vaultPda, toPubkey: recipient, lamports: 7n }),
      ],
    });
    putVaultTransaction(chain, msPda, 5n, alice.publicKey, decodedMessage(message, vaultPda));
    putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, bob.publicKey]);

    const info = await adapterFor(carol).proposalInfo(5n);
    expect(info.status).toBe('approved');
    expect(info.approvals).toHaveLength(2);

    await adapterFor(carol).execute(5n);
    const tx = chain.sent[0]!;
    expect(signedBy(tx, carol.publicKey)).toBe(true);
    const keys = tx.message.staticAccountKeys;
    expect(keys.some((k) => k.equals(vaultPda))).toBe(true);
    expect(keys.some((k) => k.equals(recipient))).toBe(true);
  });

  describe('time lock', () => {
    const nowSec = () => Math.floor(Date.now() / 1000);

    /** A vault transaction for a 7-lamport transfer, stored as the program would. */
    const putTransfer = () => {
      const message = new TransactionMessage({
        payerKey: vaultPda,
        recentBlockhash: Keypair.generate().publicKey.toBase58(),
        instructions: [
          SystemProgram.transfer({ fromPubkey: vaultPda, toPubkey: recipient, lamports: 7n }),
        ],
      });
      putVaultTransaction(chain, msPda, 5n, alice.publicKey, decodedMessage(message, vaultPda));
    };

    it('refuses to execute before the time lock has passed and sends nothing', async () => {
      putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, bob.publicKey], nowSec() - 10);
      putMultisig(
        chain,
        msPda,
        [alice, bob, carol].map((k) => ({ key: k.publicKey, permissions: Permissions.all() })),
        2,
        4,
        3600,
      );
      await expect(adapterFor(carol).execute(5n)).rejects.toThrow(
        /proposal 5 is time-locked until /,
      );
      expect(chain.sent).toHaveLength(0);
    });

    it('executes once the time lock has passed', async () => {
      putTransfer();
      putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, bob.publicKey], nowSec() - 7200);
      putMultisig(
        chain,
        msPda,
        [alice, bob, carol].map((k) => ({ key: k.publicKey, permissions: Permissions.all() })),
        2,
        4,
        3600,
      );
      await adapterFor(carol).execute(5n);
      expect(chain.sent).toHaveLength(1);
    });

    it('executes with a zero time lock right after approval', async () => {
      putTransfer();
      putProposal(chain, msPda, 5n, 'Approved', [alice.publicKey, bob.publicKey], nowSec());
      await adapterFor(carol).execute(5n);
      expect(chain.sent).toHaveLength(1);
    });
  });
});
