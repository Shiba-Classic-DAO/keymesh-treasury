/**
 * Squads v4 multisig adapter.
 *
 * The treasury is a Squads v4 multisig (program `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`,
 * the `PROGRAM_ADDRESS` exported by `@sqds/multisig` 2.1.4). Funds live in the
 * multisig's vault PDA. That PDA is derived from the multisig address and a
 * vault index, so it stays the same when members or the threshold change.
 *
 * Flow for a payment:
 *   1. `proposeTransfer`  → `vault_transaction_create` + `proposal_create` (one tx)
 *   2. `approve`          → `proposal_approve`, once per member, M times
 *   3. `execute`          → `vault_transaction_execute` once the proposal is Approved
 *
 * The Squads program enforces membership, permissions and the threshold on
 * chain. Every on-chain signature is the member's Ed25519 wallet signature.
 * Client-side checks in this file read members and threshold from the
 * on-chain multisig account, never from caller-supplied values.
 *
 * All transactions are built with the SDK's `transactions.*` / `instructions.*`
 * builders and signed through a `TransactionSigner`, so a browser wallet can
 * sign without exposing a keypair.
 */

import * as multisig from '@sqds/multisig';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type Commitment,
} from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2';
import bs58 from 'bs58';
import type { TreasuryWalletDescriptor } from './treasury';
import type {
  ChainId,
  CreatedMultisig,
  MultisigConfig,
  MultisigProposalInfo,
  MultisigProposalStatus,
  MultisigProvider,
  OnChainMultisigConfig,
  ProposedTransfer,
  TransactionSigner,
} from './abstractions';

const { Permission, Permissions } = multisig.types;

/** Squads v4 program id, as exported by the installed SDK. */
export const SQUADS_V4_PROGRAM_ID: string = multisig.PROGRAM_ADDRESS;

/** Time lock for a new multisig when the caller gives none: one day, in seconds. */
export const DEFAULT_TIME_LOCK_SECONDS = 86_400;

/** Largest time lock the Squads program accepts: 90 days, in seconds. */
export const MAX_TIME_LOCK_SECONDS = 7_776_000;

export type VersionedTxSigner = TransactionSigner<VersionedTransaction>;

/** Wrap a local keypair as a signer (scripts and tests only; never in the UI). */
export function keypairSigner(kp: Keypair): VersionedTxSigner {
  return {
    address: () => kp.publicKey.toBase58(),
    signTransaction: async (tx) => {
      tx.sign([kp]);
      return tx;
    },
  };
}

export interface SquadsAdapterOptions {
  connection: Connection;
  chainId: Extract<ChainId, 'solana-devnet' | 'solana-mainnet'>;
  /** The member (or creator) who signs and pays for the transactions. */
  signer: VersionedTxSigner;
  /** Existing multisig to attach to. Omit before `createMultisig`. */
  multisigAddress?: string;
  /** Vault index; 0 is the default vault. */
  vaultIndex?: number;
  /** Override for tests against a locally deployed program. */
  programId?: string;
  commitment?: Commitment;
}

// ──────────────────────────────────────────────────────────────────────────────
// Instruction hash — a canonical encoding of the wrapped transaction message.
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Shape shared by the SDK's decoded `TransactionMessage` (what a proposer
 * sends) and the on-chain `VaultTransaction.message` (what the program stored).
 */
export interface VaultMessageLike {
  numSigners: number;
  numWritableSigners: number;
  numWritableNonSigners: number;
  accountKeys: PublicKey[];
  instructions: {
    programIdIndex: number;
    accountIndexes: ArrayLike<number>;
    data: ArrayLike<number>;
  }[];
  addressTableLookups: {
    accountKey: PublicKey;
    writableIndexes: ArrayLike<number>;
    readonlyIndexes: ArrayLike<number>;
  }[];
}

const IX_HASH_DOMAIN = new TextEncoder().encode('keymesh/squads-v4/vault-message/v1');

class ByteWriter {
  private parts: number[] = [];
  u8(n: number): this {
    if (!Number.isInteger(n) || n < 0 || n > 0xff) throw new Error(`u8 out of range: ${n}`);
    this.parts.push(n);
    return this;
  }
  u32(n: number): this {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error(`u32 out of range: ${n}`);
    this.parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
    return this;
  }
  bytes(b: ArrayLike<number>): this {
    for (let i = 0; i < b.length; i++) this.u8(b[i]!);
    return this;
  }
  vec(b: ArrayLike<number>): this {
    return this.u32(b.length).bytes(b);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

/** Canonical, length-prefixed encoding of a vault transaction message. */
export function encodeVaultMessage(m: VaultMessageLike): Uint8Array {
  const w = new ByteWriter().bytes(IX_HASH_DOMAIN);
  w.u8(m.numSigners).u8(m.numWritableSigners).u8(m.numWritableNonSigners);
  w.u32(m.accountKeys.length);
  for (const k of m.accountKeys) w.bytes(k.toBytes());
  w.u32(m.instructions.length);
  for (const ix of m.instructions) {
    w.u8(ix.programIdIndex).vec(ix.accountIndexes).vec(ix.data);
  }
  w.u32(m.addressTableLookups.length);
  for (const l of m.addressTableLookups) {
    w.bytes(l.accountKey.toBytes()).vec(l.writableIndexes).vec(l.readonlyIndexes);
  }
  return w.done();
}

/** SHA-256 over `encodeVaultMessage`. This is the "instruction hash". */
export function instructionHashOf(m: VaultMessageLike): Uint8Array {
  return sha256(encodeVaultMessage(m));
}

/**
 * Instruction hash of a message before it is put on chain, computed from the
 * exact bytes the SDK sends to `vault_transaction_create`.
 */
export function instructionHashForTransactionMessage(
  message: TransactionMessage,
  vaultPda: PublicKey,
): Uint8Array {
  const bytes = multisig.utils.transactionMessageToMultisigTransactionMessageBytes({
    message,
    vaultPda,
  });
  const [decoded] = multisig.types.transactionMessageBeet.deserialize(Buffer.from(bytes));
  return instructionHashOf(decoded);
}

// ──────────────────────────────────────────────────────────────────────────────
// Adapter
// ──────────────────────────────────────────────────────────────────────────────

function proposalStatusOf(kind: string): MultisigProposalStatus {
  switch (kind) {
    case 'Draft':
      return 'draft';
    case 'Active':
      return 'active';
    case 'Rejected':
      return 'rejected';
    case 'Approved':
      return 'approved';
    case 'Executing':
      return 'executing';
    case 'Executed':
      return 'executed';
    case 'Cancelled':
      return 'cancelled';
    default:
      throw new Error(`unknown Squads proposal status ${kind}`);
  }
}

export class SquadsMultisigAdapter implements MultisigProvider {
  private readonly conn: Connection;
  private readonly signer: VersionedTxSigner;
  private readonly programId: PublicKey;
  private readonly vaultIdx: number;
  private readonly commitment: Commitment;
  private readonly _chainId: Extract<ChainId, 'solana-devnet' | 'solana-mainnet'>;
  private msPda: PublicKey | null;

  constructor(opts: SquadsAdapterOptions) {
    this.conn = opts.connection;
    this.signer = opts.signer;
    this._chainId = opts.chainId;
    this.programId = new PublicKey(opts.programId ?? SQUADS_V4_PROGRAM_ID);
    this.vaultIdx = opts.vaultIndex ?? 0;
    this.commitment = opts.commitment ?? 'confirmed';
    this.msPda = opts.multisigAddress ? new PublicKey(opts.multisigAddress) : null;
  }

  chainId(): ChainId {
    return this._chainId;
  }

  signerAddress(): string {
    return this.signer.address();
  }

  multisigAddress(): string {
    return this.requireMultisig().toBase58();
  }

  vaultAddress(): string {
    return this.vaultPda().toBase58();
  }

  private requireMultisig(): PublicKey {
    if (!this.msPda) throw new Error('no multisig attached: create one or pass multisigAddress');
    return this.msPda;
  }

  private vaultPda(): PublicKey {
    const [vault] = multisig.getVaultPda({
      multisigPda: this.requireMultisig(),
      index: this.vaultIdx,
      programId: this.programId,
    });
    return vault;
  }

  private signerKey(): PublicKey {
    return new PublicKey(this.signer.address());
  }

  private async sendAndConfirm(
    tx: VersionedTransaction,
    blockhash: string,
    lastValidBlockHeight: number,
  ): Promise<string> {
    const signed = await this.signer.signTransaction(tx);
    const signature = await this.conn.sendRawTransaction(signed.serialize(), {
      skipPreflight: false,
      preflightCommitment: this.commitment,
    });
    const res = await this.conn.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      this.commitment,
    );
    if (res.value.err) {
      throw new Error(`transaction ${signature} failed: ${JSON.stringify(res.value.err)}`);
    }
    return signature;
  }

  private async fetchMultisig(): Promise<multisig.accounts.Multisig> {
    return multisig.accounts.Multisig.fromAccountAddress(
      this.conn,
      this.requireMultisig(),
      this.commitment,
    );
  }

  async createMultisig(config: MultisigConfig): Promise<CreatedMultisig> {
    const unique = new Set(config.members);
    if (unique.size !== config.members.length) throw new Error('duplicate member');
    if (config.members.length === 0) throw new Error('at least one member required');
    if (!Number.isInteger(config.threshold) || config.threshold < 1) {
      throw new Error('threshold must be a positive integer');
    }
    if (config.threshold > config.members.length) {
      throw new Error(
        `threshold ${config.threshold} exceeds member count ${config.members.length}`,
      );
    }
    if (
      config.timeLockSeconds !== undefined &&
      (!Number.isInteger(config.timeLockSeconds) ||
        config.timeLockSeconds < 0 ||
        config.timeLockSeconds > MAX_TIME_LOCK_SECONDS)
    ) {
      throw new Error(`timeLockSeconds must be an integer between 0 and ${MAX_TIME_LOCK_SECONDS}`);
    }
    const members = config.members.map((m) => ({
      key: new PublicKey(m), // throws on an invalid address
      permissions: Permissions.all(),
    }));

    const createKey = Keypair.generate();
    const [multisigPda] = multisig.getMultisigPda({
      createKey: createKey.publicKey,
      programId: this.programId,
    });
    const [programConfigPda] = multisig.getProgramConfigPda({ programId: this.programId });
    const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(
      this.conn,
      programConfigPda,
      this.commitment,
    );

    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash(this.commitment);
    const tx = multisig.transactions.multisigCreateV2({
      blockhash,
      treasury: programConfig.treasury,
      createKey: createKey.publicKey,
      creator: this.signerKey(),
      multisigPda,
      // No config authority: member or threshold changes need an M-of-N
      // config transaction, so no single key can rewrite the multisig.
      configAuthority: null,
      threshold: config.threshold,
      members,
      timeLock: config.timeLockSeconds ?? DEFAULT_TIME_LOCK_SECONDS,
      rentCollector: null,
      programId: this.programId,
    });
    tx.sign([createKey]);
    const signature = await this.sendAndConfirm(tx, blockhash, lastValidBlockHeight);

    this.msPda = multisigPda;
    return {
      multisigAddress: multisigPda.toBase58(),
      createKey: createKey.publicKey.toBase58(),
      vaultAddress: this.vaultAddress(),
      programId: this.programId.toBase58(),
      signature,
    };
  }

  async readConfig(): Promise<OnChainMultisigConfig> {
    const ms = await this.fetchMultisig();
    return {
      members: ms.members.map((m) => m.key.toBase58()),
      voters: ms.members
        .filter((m) => Permissions.has(m.permissions, Permission.Vote))
        .map((m) => m.key.toBase58()),
      threshold: ms.threshold,
      transactionIndex: multisig.utils.toBigInt(ms.transactionIndex),
      timeLockSeconds: ms.timeLock,
    };
  }

  private async requireOnChainPermission(
    ms: multisig.accounts.Multisig,
    permission: (typeof Permission)[keyof typeof Permission],
    action: string,
  ): Promise<void> {
    const me = this.signerKey();
    const entry = ms.members.find((m) => m.key.equals(me));
    if (!entry || !Permissions.has(entry.permissions, permission)) {
      throw new Error(`${me.toBase58()} is not allowed to ${action} on this multisig`);
    }
  }

  async proposeTransfer(to: string, lamports: bigint): Promise<ProposedTransfer> {
    if (lamports <= 0n) throw new Error('amount must be positive');
    const ms = await this.fetchMultisig();
    await this.requireOnChainPermission(ms, Permission.Initiate, 'propose');
    const multisigPda = this.requireMultisig();
    const vaultPda = this.vaultPda();
    const transactionIndex = multisig.utils.toBigInt(ms.transactionIndex) + 1n;

    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash(this.commitment);
    // The inner message is executed later by the program with the vault as
    // signer; its blockhash is not used for that, any recent one will do.
    const transferMessage = new TransactionMessage({
      payerKey: vaultPda,
      recentBlockhash: blockhash,
      instructions: [
        SystemProgram.transfer({ fromPubkey: vaultPda, toPubkey: new PublicKey(to), lamports }),
      ],
    });
    const instructionHash = instructionHashForTransactionMessage(transferMessage, vaultPda);

    const creator = this.signerKey();
    const createIx = multisig.instructions.vaultTransactionCreate({
      multisigPda,
      transactionIndex,
      creator,
      vaultIndex: this.vaultIdx,
      ephemeralSigners: 0,
      transactionMessage: transferMessage,
      programId: this.programId,
    });
    const proposalIx = multisig.instructions.proposalCreate({
      multisigPda,
      transactionIndex,
      creator,
      programId: this.programId,
    });
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: creator,
        recentBlockhash: blockhash,
        instructions: [createIx, proposalIx],
      }).compileToV0Message(),
    );
    const signature = await this.sendAndConfirm(tx, blockhash, lastValidBlockHeight);
    return { transactionIndex, instructionHash, signature };
  }

  async instructionHash(transactionIndex: bigint): Promise<Uint8Array> {
    const [txPda] = multisig.getTransactionPda({
      multisigPda: this.requireMultisig(),
      index: transactionIndex,
      programId: this.programId,
    });
    const vt = await multisig.accounts.VaultTransaction.fromAccountAddress(
      this.conn,
      txPda,
      this.commitment,
    );
    return instructionHashOf(vt.message);
  }

  async approve(transactionIndex: bigint): Promise<string> {
    const ms = await this.fetchMultisig();
    await this.requireOnChainPermission(ms, Permission.Vote, 'vote');
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash(this.commitment);
    const tx = multisig.transactions.proposalApprove({
      blockhash,
      feePayer: this.signerKey(),
      multisigPda: this.requireMultisig(),
      transactionIndex,
      member: this.signerKey(),
      programId: this.programId,
    });
    return this.sendAndConfirm(tx, blockhash, lastValidBlockHeight);
  }

  async proposalInfo(transactionIndex: bigint): Promise<MultisigProposalInfo> {
    const ms = await this.fetchMultisig();
    const [proposalPda] = multisig.getProposalPda({
      multisigPda: this.requireMultisig(),
      transactionIndex,
      programId: this.programId,
    });
    const info = await this.conn.getAccountInfo(proposalPda, this.commitment);
    if (!info) {
      return { transactionIndex, status: 'none', approvals: [], threshold: ms.threshold };
    }
    const [proposal] = multisig.accounts.Proposal.fromAccountInfo(info);
    if (!proposal.multisig.equals(this.requireMultisig())) {
      throw new Error('proposal belongs to a different multisig');
    }
    const status = proposal.status;
    return {
      transactionIndex,
      status: proposalStatusOf(status.__kind),
      approvals: proposal.approved.map((k) => k.toBase58()),
      threshold: ms.threshold,
      ...(status.__kind === 'Approved'
        ? { approvedAt: Number(multisig.utils.toBigInt(status.timestamp)) }
        : {}),
    };
  }

  async execute(transactionIndex: bigint): Promise<string> {
    const ms = await this.fetchMultisig();
    await this.requireOnChainPermission(ms, Permission.Execute, 'execute');
    const info = await this.proposalInfo(transactionIndex);
    if (info.status !== 'approved') {
      throw new Error(`proposal ${transactionIndex} is ${info.status}, not approved`);
    }
    // Defence in depth, the program enforces the same: count approvals of
    // current on-chain voters against the on-chain threshold.
    const voters = new Set(
      ms.members
        .filter((m) => Permissions.has(m.permissions, Permission.Vote))
        .map((m) => m.key.toBase58()),
    );
    const counted = info.approvals.filter((a) => voters.has(a)).length;
    if (counted < ms.threshold) {
      throw new Error(`only ${counted} of ${ms.threshold} required approvals on chain`);
    }
    // The program enforces the time lock too; this only gives a clear error.
    if (info.approvedAt !== undefined) {
      const executableAt = info.approvedAt + ms.timeLock;
      if (executableAt > Math.floor(Date.now() / 1000)) {
        throw new Error(
          `proposal ${transactionIndex} is time-locked until ${new Date(executableAt * 1000).toISOString()}`,
        );
      }
    }

    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash(this.commitment);
    const tx = await multisig.transactions.vaultTransactionExecute({
      connection: this.conn,
      blockhash,
      feePayer: this.signerKey(),
      multisigPda: this.requireMultisig(),
      transactionIndex,
      member: this.signerKey(),
      programId: this.programId,
    });
    return this.sendAndConfirm(tx, blockhash, lastValidBlockHeight);
  }
}

/** Factory used by the UI: it only ever sees the MultisigProvider interface. */
export function createSquadsProvider(opts: SquadsAdapterOptions): MultisigProvider {
  return new SquadsMultisigAdapter(opts);
}

/**
 * Build the treasury wallet descriptor for a freshly created multisig. Also
 * generates the keypair of the encrypted state-sync account (devnet proof of
 * concept; see state-sync.ts).
 */
export function describeTreasuryWallet(
  created: CreatedMultisig,
  network: TreasuryWalletDescriptor['network'],
  vaultIndex = 0,
): TreasuryWalletDescriptor {
  const sync = Keypair.generate();
  return {
    multisigAddress: created.multisigAddress,
    createKey: created.createKey,
    vaultIndex,
    solanaAddress: created.vaultAddress,
    programId: created.programId,
    network,
    createdAt: Date.now(),
    syncAccountPubkey: sync.publicKey.toBase58(),
    syncAccountSecretKey: bs58.encode(sync.secretKey),
  };
}
