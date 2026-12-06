/**
 * Treasury state model.
 *
 * State lives encrypted in SecureStorage (PQ-hardened AES-256-GCM at rest).
 * Treasury-wide state that must be consistent across members is signed
 * by ML-DSA-65 (PQ signature) by whoever proposes the change.
 *
 * In a later iteration this state could be mirrored to IPFS/Arweave/Solana
 * accounts so members on different devices see the same canonical state
 * without trusting a single server.
 */

import type { TreasuryWalletDescriptor, ApprovalRecord, TransactionProposal } from './lit-client';

export interface Member {
  /** Solana pubkey (base58) — used to verify approval signatures. */
  solanaPubkey: string;
  /** Human-readable label. */
  label: string;
  /** ML-DSA-65 public key (hex) — for PQ-hardened off-chain attestations. */
  pqPublicKey?: string;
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
  /** Wallet descriptor — the Lit + Solana identity of the treasury. */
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
}

import { randomBytes, bytesToHex } from '@noble/hashes/utils';

export function createInitialTreasuryState(
  wallet: TreasuryWalletDescriptor,
  founder: Member,
  threshold: number,
): TreasuryState {
  return {
    wallet,
    members: [founder],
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
    epoch: state.epoch + 1,
    updatedAt: Date.now(),
  };
}

export function removeMember(state: TreasuryState, pubkey: string): TreasuryState {
  return {
    ...state,
    members: state.members.filter((m) => m.solanaPubkey !== pubkey),
    epoch: state.epoch + 1,
    updatedAt: Date.now(),
  };
}

export function addProposal(
  state: TreasuryState,
  proposal: TransactionProposal,
): TreasuryState {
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
