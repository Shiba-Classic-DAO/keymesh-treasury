/**
 * ML-DSA-65 approval attestations for Squads proposals.
 *
 * On chain, a member approves a proposal with an Ed25519 wallet signature
 * (Squads `proposal_approve`). That is what moves funds, and its security is
 * Ed25519's: it is not post-quantum.
 *
 * In addition, each member signs an attestation with their ML-DSA-65 key over
 * a fixed binary encoding of
 *
 *     domain tag ‖ version ‖ multisig PDA (32) ‖ transaction index (u64 LE) ‖ instruction hash (32)
 *
 * and the record is kept. These attestations do not authorise anything on
 * chain. They make each approval provable later with a post-quantum signature,
 * independent of Ed25519.
 *
 * Verification always takes the member's ML-DSA public key from the local,
 * trusted member registry, never from the record itself, and takes members
 * and threshold from the on-chain multisig account.
 */

import { PublicKey } from '@solana/web3.js';
import { mlDsaSign, mlDsaVerify, fromHex, toHex } from './pq-crypto';
import type { ApprovalRecord, Member } from './treasury';
import type { MultisigProvider, OnChainMultisigConfig } from './abstractions';

export const APPROVAL_ATTESTATION_DOMAIN = 'keymesh/squads-v4/approval';
export const APPROVAL_ATTESTATION_VERSION = 1;

export interface ApprovalSubject {
  /** Multisig PDA (base58). */
  multisigAddress: string;
  /** Squads transaction index. */
  transactionIndex: bigint;
  /** 32-byte instruction hash (see `instructionHashOf`). */
  instructionHash: Uint8Array;
}

const U64_MAX = (1n << 64n) - 1n;

/** Canonical byte encoding that members sign. */
export function encodeApprovalSubject(s: ApprovalSubject): Uint8Array {
  const domain = new TextEncoder().encode(APPROVAL_ATTESTATION_DOMAIN);
  const pda = new PublicKey(s.multisigAddress).toBytes();
  if (s.instructionHash.length !== 32) throw new Error('instruction hash must be 32 bytes');
  if (s.transactionIndex < 0n || s.transactionIndex > U64_MAX) {
    throw new Error('transaction index out of u64 range');
  }
  const out = new Uint8Array(domain.length + 1 + 32 + 8 + 32);
  let o = 0;
  out.set(domain, o);
  o += domain.length;
  out[o++] = APPROVAL_ATTESTATION_VERSION;
  out.set(pda, o);
  o += 32;
  new DataView(out.buffer).setBigUint64(o, s.transactionIndex, true);
  o += 8;
  out.set(s.instructionHash, o);
  return out;
}

export function signApprovalAttestation(pqSecretKey: Uint8Array, s: ApprovalSubject): Uint8Array {
  return mlDsaSign(pqSecretKey, encodeApprovalSubject(s));
}

export function verifyApprovalAttestation(
  pqPublicKey: Uint8Array,
  s: ApprovalSubject,
  signature: Uint8Array,
): boolean {
  let msg: Uint8Array;
  try {
    msg = encodeApprovalSubject(s);
  } catch {
    return false;
  }
  return mlDsaVerify(pqPublicKey, msg, signature);
}

export interface QuorumResult {
  /** Members whose attestation verified (base58), deduplicated. */
  attested: string[];
  /** Threshold from the on-chain account. */
  threshold: number;
  met: boolean;
}

/**
 * Count valid ML-DSA approval attestations for one proposal.
 *
 * Pure helper behind `verifyOnChainApprovalQuorum`, which fetches `onChain`
 * and the subject from the chain itself.
 * - `onChain` must come from `MultisigProvider.readConfig()`, not from the caller.
 * - `registry` is the locally trusted member list; it supplies the ML-DSA keys.
 * - A record counts only if its member is an on-chain voter AND in the
 *   registry with an ML-DSA key AND the signature verifies.
 */
export function verifyApprovalQuorum(
  records: ApprovalRecord[],
  subject: ApprovalSubject,
  onChain: Pick<OnChainMultisigConfig, 'voters' | 'threshold'>,
  registry: Member[],
): QuorumResult {
  const voters = new Set(onChain.voters);
  const keys = new Map(
    registry.filter((m) => m.pqPublicKey).map((m) => [m.solanaPubkey, m.pqPublicKey as string]),
  );
  const attested = new Set<string>();
  for (const r of records) {
    if (attested.has(r.memberPubkey)) continue;
    if (!voters.has(r.memberPubkey)) continue;
    const pk = keys.get(r.memberPubkey);
    if (!pk || !r.pqSignature) continue;
    let ok: boolean;
    try {
      ok = verifyApprovalAttestation(fromHex(pk), subject, fromHex(r.pqSignature));
    } catch {
      ok = false;
    }
    if (ok) attested.add(r.memberPubkey);
  }
  return {
    attested: [...attested],
    threshold: onChain.threshold,
    met: attested.size >= onChain.threshold,
  };
}

/**
 * Quorum check for one Squads proposal with everything taken from the chain:
 * members, voters and threshold from the multisig account, the instruction
 * hash from the stored vault transaction. Only the ML-DSA keys come from the
 * local registry. Prefer this over calling `verifyApprovalQuorum` directly.
 */
export async function verifyOnChainApprovalQuorum(
  provider: MultisigProvider,
  transactionIndex: bigint,
  records: ApprovalRecord[],
  registry: Member[],
): Promise<QuorumResult> {
  const [onChain, instructionHash] = await Promise.all([
    provider.readConfig(),
    provider.instructionHash(transactionIndex),
  ]);
  return verifyApprovalQuorum(
    records,
    { multisigAddress: provider.multisigAddress(), transactionIndex, instructionHash },
    onChain,
    registry,
  );
}

/**
 * Approve on chain and produce the ML-DSA attestation in one step.
 *
 * The instruction hash is read from the on-chain vault transaction, so the
 * member attests to what the program actually stored.
 */
export async function approveWithAttestation(
  provider: MultisigProvider,
  transactionIndex: bigint,
  member: { solanaPubkey: string; pqPublicKey?: string; pqSecretKey?: string },
  /** Hex hash the member was shown; approval is refused if the chain differs. */
  expectedInstructionHash?: string,
): Promise<ApprovalRecord> {
  const instructionHash = await provider.instructionHash(transactionIndex);
  if (
    expectedInstructionHash !== undefined &&
    toHex(instructionHash) !== expectedInstructionHash.toLowerCase()
  ) {
    throw new Error('on-chain transaction does not match the proposal shown; not approving');
  }
  const signature = await provider.approve(transactionIndex);
  const record: ApprovalRecord = {
    memberPubkey: member.solanaPubkey,
    signature,
    signedAt: Date.now(),
  };
  if (member.pqSecretKey) {
    const sig = signApprovalAttestation(fromHex(member.pqSecretKey), {
      multisigAddress: provider.multisigAddress(),
      transactionIndex,
      instructionHash,
    });
    record.pqSignature = toHex(sig);
    record.pqPublicKey = member.pqPublicKey;
  }
  return record;
}
