/**
 * Treasury state model.
 *
 * State lives encrypted in SecureStorage (PQ-hardened AES-256-GCM at rest).
 * Treasury-wide state that must be consistent across members is signed
 * by ML-DSA-65 (PQ signature) by whoever proposes the change.
 *
 * The treasury itself is a Squads v4 multisig on Solana. This state is a
 * local, off-chain mirror: the on-chain multisig account is the authority for
 * members, threshold and proposal status. Nothing in here gates a payment.
 */

import type { ChainId } from './abstractions';
import type { MemberKeyCard } from './member-keys';

/**
 * Identity of the treasury on chain: a Squads v4 multisig and its vault.
 */
export interface TreasuryWalletDescriptor {
  /** Squads v4 multisig account address (PDA derived from `createKey`). */
  multisigAddress: string;
  /** One-time key used to derive the multisig PDA (public key only). */
  createKey: string;
  /** Vault index inside the multisig (0 = default vault). */
  vaultIndex: number;
  /**
   * The treasury address: the vault PDA. Funds are sent here. It stays the
   * same when members or the threshold change.
   */
  solanaAddress: string;
  /** Squads v4 program id the multisig lives under. */
  programId: string;
  /** Solana cluster. */
  network: Extract<ChainId, 'solana-devnet' | 'solana-mainnet'>;
  /** When the multisig was created (epoch ms). */
  createdAt: number;
  /** Public key of the Solana account used for encrypted state sync. */
  syncAccountPubkey: string;
  /** Secret key (base58) of the sync account. Devnet proof of concept only. */
  syncAccountSecretKey: string;
}

/**
 * A member's approval of a Squads proposal.
 *
 * `signature` is the Solana signature of the member's on-chain
 * `proposal_approve` transaction (Ed25519, checked by the Squads program).
 * `pqSignature` is an additional ML-DSA-65 attestation over
 * (multisig, transaction index, instruction hash), see `approval-attestation.ts`.
 * `pqPublicKey` is informational only: verification always uses the key from
 * the local member registry, never the key a record brings with it.
 */
export interface ApprovalRecord {
  memberPubkey: string; // member's Solana pubkey (base58)
  signature: string; // on-chain approval tx signature (base58)
  signedAt: number; // epoch ms
  pqPublicKey?: string; // hex, informational
  pqSignature?: string; // hex, ML-DSA-65 approval attestation
}

/** A vault transaction proposal on the Squads multisig. */
export interface TransactionProposal {
  proposalId: string; // local id (UUID)
  treasuryAddress: string; // vault PDA (base58)
  multisigAddress: string; // multisig PDA (base58)
  transactionIndex: string; // Squads transaction index (u64 as decimal string)
  instructionHash: string; // hex, see instructionHash() in squads-adapter.ts
  description: string; // human-readable summary
  threshold: number; // M, as read from chain when proposed
  totalMembers: number; // N, as read from chain when proposed
  proposedBy: string; // member pubkey
  proposedAt: number; // epoch ms
  expiresAt: number; // epoch ms
}

export interface Member {
  /** Solana pubkey (base58) — used to verify approval signatures. */
  solanaPubkey: string;
  /** Human-readable label. */
  label: string;
  /** ML-DSA-65 public key (hex) — for PQ-hardened off-chain attestations. */
  pqPublicKey?: string;
  /**
   * ML-KEM-768 public key (hex). The rotated sync key is sealed to it when a
   * member is removed. Set together with `pqPublicKey`, see `member-keys.ts`.
   */
  kemPublicKey?: string;
  /** When the member joined. */
  joinedAt: number;
}

export type ProposalStatus =
  | 'pending' // collecting approvals
  | 'ready' // threshold met, awaiting submission
  | 'submitted' // signed and broadcast
  | 'confirmed' // on chain
  | 'failed' // broadcast or chain error
  | 'expired'; // expiry passed before threshold

export interface ProposalState {
  proposal: TransactionProposal;
  approvals: ApprovalRecord[];
  status: ProposalStatus;
  signature?: string; // Solana tx signature once submitted
  lastUpdated: number;
}

export interface TreasuryState {
  /** Wallet descriptor — the Squads multisig and vault of the treasury. */
  wallet: TreasuryWalletDescriptor;
  /** Member registry. */
  members: Member[];
  /** Signing threshold. */
  threshold: number;
  /** Current epoch number (incremented on member change or share refresh). */
  epoch: number;
  /** Active and historical proposals. */
  proposals: Record<string, ProposalState>;
  /** When the state was last modified. */
  updatedAt: number;
  /** Symmetric key (hex) used to encrypt the shared state blob for cross-device sync. */
  syncKey: string;
  /**
   * ML-DSA-65 signatures of members over the current configuration (wallet,
   * members, threshold, syncKey). A synced remote state that changes the
   * configuration is only adopted with signatures from at least `threshold`
   * members of the locally trusted configuration. See `state-sync.ts`.
   */
  configAttestations?: ConfigAttestation[];
  /**
   * Key cards of members who brought in their PQ keys after being added
   * (Solana key -> card). They back an empty-slot fill, see `member-keys.ts`.
   */
  keyCards?: Record<string, MemberKeyCard>;
}

export interface ConfigAttestation {
  memberPubkey: string; // signer's Solana pubkey (base58)
  pqSignature: string; // hex, ML-DSA-65 over configDigest()
}

import { randomBytes, bytesToHex } from '@noble/hashes/utils';

export function createInitialTreasuryState(
  wallet: TreasuryWalletDescriptor,
  founder: Member,
  threshold: number,
  otherMembers: Member[] = [],
): TreasuryState {
  return {
    wallet,
    members: [founder, ...otherMembers],
    threshold,
    epoch: 0,
    proposals: {},
    updatedAt: Date.now(),
    syncKey: bytesToHex(randomBytes(32)),
  };
}

export function addMember(state: TreasuryState, member: Member): TreasuryState {
  if (state.members.some((m) => m.solanaPubkey === member.solanaPubkey)) {
    throw new Error('member already exists');
  }
  return {
    ...state,
    members: [...state.members, member],
    configAttestations: [],
    epoch: state.epoch + 1,
    updatedAt: Date.now(),
  };
}

export function removeMember(state: TreasuryState, pubkey: string): TreasuryState {
  return {
    ...state,
    members: state.members.filter((m) => m.solanaPubkey !== pubkey),
    configAttestations: [],
    epoch: state.epoch + 1,
    updatedAt: Date.now(),
  };
}

export function addProposal(state: TreasuryState, proposal: TransactionProposal): TreasuryState {
  if (state.proposals[proposal.proposalId]) {
    throw new Error(`proposal ${proposal.proposalId} already exists`);
  }
  return {
    ...state,
    proposals: {
      ...state.proposals,
      [proposal.proposalId]: {
        proposal,
        approvals: [],
        status: 'pending',
        lastUpdated: Date.now(),
      },
    },
    updatedAt: Date.now(),
  };
}

export function recordApproval(
  state: TreasuryState,
  proposalId: string,
  approval: ApprovalRecord,
): TreasuryState {
  const ps = state.proposals[proposalId];
  if (!ps) throw new Error(`unknown proposal ${proposalId}`);
  if (ps.status !== 'pending') return state;

  // dedupe — one approval per member
  const without = ps.approvals.filter((a) => a.memberPubkey !== approval.memberPubkey);
  const next = [...without, approval];

  // Local hint only: these records are not verified here. Whether a payment
  // may execute is decided by the on-chain Squads proposal status.
  const reached = next.length >= ps.proposal.threshold;
  return {
    ...state,
    proposals: {
      ...state.proposals,
      [proposalId]: {
        ...ps,
        approvals: next,
        status: reached ? 'ready' : 'pending',
        lastUpdated: Date.now(),
      },
    },
    updatedAt: Date.now(),
  };
}

export function markSubmitted(
  state: TreasuryState,
  proposalId: string,
  signature: string,
): TreasuryState {
  const ps = state.proposals[proposalId];
  if (!ps) throw new Error(`unknown proposal ${proposalId}`);
  return {
    ...state,
    proposals: {
      ...state.proposals,
      [proposalId]: {
        ...ps,
        status: 'submitted',
        signature,
        lastUpdated: Date.now(),
      },
    },
    updatedAt: Date.now(),
  };
}
