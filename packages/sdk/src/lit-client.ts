/**
 * Lit Protocol integration: PKPs + Solana Wrapped Keys.
 *
 * Architecture for keymesh-treasury:
 *
 *   1. Each DAO member authenticates via SIWS (Sign-in With Solana) to Lit
 *      and gets a session signature.
 *   2. The treasury has a single PKP (Programmable Key Pair) that owns one
 *      Solana Wrapped Key (Ed25519). The PKP acts as the policy enforcer.
 *   3. The Wrapped Key is the treasury's Solana wallet. Its address is stable
 *      across all member rotations.
 *   4. When a transaction is proposed, members submit signed approval records
 *      (off-chain, ML-DSA-signed for PQ-hardening).
 *   5. Once threshold M-of-N approvals are collected, the approval bundle is
 *      sent to Lit. A custom Lit Action verifies the bundle inside the TEE.
 *   6. If the Lit Action approves, it triggers the Wrapped Key Solana signing
 *      flow inside the TEE and returns the signed tx, which we broadcast.
 *
 * Lit's internal threshold network rotates its node shares periodically (DKG
 * resharing). Combined with our member-key rotation and Solana address
 * stability, the "rotating shares with stable address" story holds end-to-end.
 *
 * NOTE: Lit's SDK has been evolving rapidly. The exact function signatures
 * below match @lit-protocol/lit-node-client v7.x. If you upgrade, cross-check
 * against https://developer.litprotocol.com for any API changes.
 */

import { LitNodeClient } from '@lit-protocol/lit-node-client';
import { LIT_NETWORK } from '@lit-protocol/constants';
import type { SessionSigsMap } from '@lit-protocol/types';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

// ──────────────────────────────────────────────────────────────────────────────
// Client lifecycle
// ──────────────────────────────────────────────────────────────────────────────

export type LitNetwork = 'datil-dev' | 'datil-test' | 'datil';

let cached: LitNodeClient | null = null;

export async function getLitClient(network: LitNetwork = 'datil-test'): Promise<LitNodeClient> {
  if (cached) return cached;
  const litNetwork = {
    'datil-dev': LIT_NETWORK.DatilDev,
    'datil-test': LIT_NETWORK.DatilTest,
    datil: LIT_NETWORK.Datil,
  }[network];
  const client = new LitNodeClient({ litNetwork, debug: false });
  await client.connect();
  cached = client;
  return client;
}

export async function disconnectLit(): Promise<void> {
  if (!cached) return;
  await cached.disconnect();
  cached = null;
}

// ──────────────────────────────────────────────────────────────────────────────
// Treasury setup: mint a PKP + attach a Solana Wrapped Key
// ──────────────────────────────────────────────────────────────────────────────

export interface TreasuryWalletDescriptor {
  /** PKP's Ethereum-style address (used as the policy controller identity). */
  pkpEthAddress: string;
  /** PKP token id (NFT id on Chronicle, Lit's policy chain). */
  pkpTokenId: string;
  /** PKP's secp256k1 public key. */
  pkpPublicKey: string;
  /** Solana Wrapped Key id (UUID v4). */
  wrappedKeyId: string;
  /** Treasury's stable Solana address (Ed25519 pubkey, base58). */
  solanaAddress: string;
  /** Network this wallet lives on. */
  network: LitNetwork;
  /** When the treasury was minted (epoch ms). */
  createdAt: number;
  /** Public key of the Solana account used for encrypted state sync. */
  syncAccountPubkey: string;
  /** Secret key (base58) of the Solana sync account. Stored here only for devnet/MVP; production uses Lit Actions or a dedicated program. */
  syncAccountSecretKey: string;
}

/**
 * Mint a new treasury wallet (PKP + Solana Wrapped Key).
 *
 * STUB — wire to @lit-protocol/contracts-sdk LitContracts.pkpNftContractUtils
 * and @lit-protocol/wrapped-keys generatePrivateKey. The exact incantation
 * depends on the auth method (SIWS, OAuth via Stytch, custom). Reference:
 *   https://developer.litprotocol.com/user-wallets/wrapped-keys/generating-wrapped-keys
 *
 * Returns the treasury descriptor that should be persisted to SecureStorage.
 */
export async function mintTreasuryWallet(
  _network: LitNetwork,
  _authSig: unknown, // SessionSigs from member who pays gas for PKP mint
): Promise<TreasuryWalletDescriptor> {
  throw new Error(
    'mintTreasuryWallet: TODO — implement against current Lit SDK. See:\n' +
      '  - LitContracts.pkpNftContractUtils.write.mint() for PKP\n' +
      '  - @lit-protocol/wrapped-keys generatePrivateKey() for Solana Wrapped Key\n' +
      '  - bindAuthMethod / addPermittedAuthMethod to attach member auth\n',
  );
}

/**
 * Mock mint a treasury wallet for UI development / testing.
 * Generates a real Solana keypair so the address is valid on devnet,
 * but the private key is discarded — never used in production.
 */
export async function mockMintTreasuryWallet(
  network: LitNetwork = 'datil-test',
): Promise<TreasuryWalletDescriptor> {
  const kp = Keypair.generate();
  const syncKp = Keypair.generate();
  const randHex = (len: number) =>
    Array.from(crypto.getRandomValues(new Uint8Array(len)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

  return {
    pkpEthAddress: '0x' + randHex(20),
    pkpTokenId: crypto.randomUUID(),
    pkpPublicKey: '0x' + randHex(33),
    wrappedKeyId: crypto.randomUUID(),
    solanaAddress: kp.publicKey.toBase58(),
    network,
    createdAt: Date.now(),
    syncAccountPubkey: syncKp.publicKey.toBase58(),
    syncAccountSecretKey: bs58.encode(syncKp.secretKey),
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Approval bundle — collected M-of-N member signatures over a tx proposal
// ──────────────────────────────────────────────────────────────────────────────

export interface ApprovalRecord {
  memberPubkey: string; // member's Solana pubkey (base58)
  signature: string; // member's signature over proposal hash (base64)
  signedAt: number; // epoch ms
  // Plus a PQ ML-DSA signature for off-chain attestation strength:
  pqPublicKey?: string; // hex
  pqSignature?: string; // hex
}

export interface TransactionProposal {
  proposalId: string; // UUID
  treasuryAddress: string; // Solana address (base58)
  unsignedTxBase64: string; // serialized Solana tx
  description: string; // human-readable summary
  threshold: number; // M
  totalMembers: number; // N
  proposedBy: string; // member pubkey
  proposedAt: number; // epoch ms
  expiresAt: number; // epoch ms
}

/**
 * Hash a proposal canonically so all members sign the same bytes.
 * Returns 32 bytes.
 */
export async function hashProposal(p: TransactionProposal): Promise<Uint8Array> {
  // canonical JSON — sort keys to ensure determinism across implementations
  const canonical = JSON.stringify(p, Object.keys(p).sort());
  const buf = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return new Uint8Array(digest);
}

// ──────────────────────────────────────────────────────────────────────────────
// Lit Action: M-of-N approval enforcer
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Lit Action source code. Deployed to IPFS, and its CID is permitted as an
 * action on the PKP so only this code can trigger Wrapped Key signing.
 *
 * The action receives:
 *   - jsParams.proposal:      TransactionProposal
 *   - jsParams.approvals:     ApprovalRecord[]
 *   - jsParams.memberPubkeys: string[]  (registered members)
 *
 * Logic:
 *   1. Hash the proposal (must match the bytes the members signed).
 *   2. Verify each approval signature against its member pubkey.
 *   3. Filter to approvals whose memberPubkey is in memberPubkeys.
 *   4. If unique valid approvals >= threshold, call Lit.Actions.signEcdsa
 *      (for the inner PKP signing flow) or the Wrapped Keys signing helper.
 *
 * NOTE: This is a template. The actual signing call inside the Lit Action
 * uses the Wrapped Keys SDK's solana sign flow. See:
 *   https://developer.litprotocol.com/user-wallets/wrapped-keys/sign-transaction
 */
export const APPROVAL_LIT_ACTION_SOURCE = `
const go = async () => {
  const { proposal, approvals, memberPubkeys } = jsParams;

  // 1. Canonical hash of the proposal
  const canonical = JSON.stringify(proposal, Object.keys(proposal).sort());
  const encoded = new TextEncoder().encode(canonical);
  const hashBuf = await crypto.subtle.digest('SHA-256', encoded);
  const proposalHash = new Uint8Array(hashBuf);

  // 2. Verify each approval (Ed25519 over proposalHash, via tweetnacl in Lit runtime)
  const valid = new Set();
  for (const a of approvals) {
    if (!memberPubkeys.includes(a.memberPubkey)) continue;
    const sigBytes = Uint8Array.from(atob(a.signature), c => c.charCodeAt(0));
    const pubBytes = bs58.decode(a.memberPubkey);
    const ok = nacl.sign.detached.verify(proposalHash, sigBytes, pubBytes);
    if (ok) valid.add(a.memberPubkey);
  }

  // 3. Threshold check
  if (valid.size < proposal.threshold) {
    Lit.Actions.setResponse({
      response: JSON.stringify({
        ok: false,
        reason: 'threshold_not_met',
        validApprovals: valid.size,
        threshold: proposal.threshold,
      }),
    });
    return;
  }

  // 4. Threshold met — trigger Wrapped Key Solana signing inside the TEE.
  //    The actual sign call is done by the wrapped-keys SDK inside Lit;
  //    this branch is the policy gate that permits it.
  Lit.Actions.setResponse({
    response: JSON.stringify({
      ok: true,
      validApprovals: valid.size,
      threshold: proposal.threshold,
      proposalHash: Array.from(proposalHash),
    }),
  });
};

go();
`;

// ──────────────────────────────────────────────────────────────────────────────
// Sign a Solana transaction via Lit (after approvals collected)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * STUB — after the approval Lit Action returns ok, call the wrapped-keys
 * signTransactionWithEncryptedKey({network:'solana',...}) to produce the
 * actual signed Solana transaction inside the TEE.
 *
 * Reference: https://developer.litprotocol.com/user-wallets/wrapped-keys/sign-transaction
 */
export async function signSolanaTxViaLit(
  _descriptor: TreasuryWalletDescriptor,
  _sessionSigs: SessionSigsMap,
  _proposal: TransactionProposal,
  _approvals: ApprovalRecord[],
): Promise<{ signedTxBase64: string; signature: string }> {
  // MOCK — simuliert eine von Lit signierte Transaktion für UI-Entwicklung.
  // In einer späteren Session wird dies durch signTransactionWithEncryptedKey
  // aus @lit-protocol/wrapped-keys ersetzt (siehe Issue #5).
  const dummySig = 'mock-lit-sig-' + Date.now();
  const encoder = new TextEncoder();
  const payload = encoder.encode(dummySig);
  const signedTxBase64 = btoa(String.fromCharCode(...payload));
  return { signedTxBase64, signature: dummySig };
}
