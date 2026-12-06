/**
 * Abstraction interfaces that decouple consumers from concrete crypto choices.
 *
 * The goal: every signature, encryption, and KDF operation goes through these
 * interfaces so that a future PQ migration (e.g. swapping threshold ECDSA for
 * threshold ML-DSA when chains adopt it) is a provider swap, not a system
 * rewrite.
 *
 * Every persisted artifact (signatures, ciphertexts, recovery shares) carries
 * a `schemeVersion` so old data remains decodable after primitive upgrades.
 */

// ──────────────────────────────────────────────────────────────────────────────
// SigningProvider — used wherever a signature is produced.
// ──────────────────────────────────────────────────────────────────────────────

export type SigningScheme =
  | 'ecdsa-secp256k1' // current chain primitive for EVM-style
  | 'ed25519' // current chain primitive for Solana/Sui/Aptos
  | 'ml-dsa-65' // post-quantum signature (FIPS 204) — off-chain today
  | 'hybrid-ed25519-ml-dsa-65'; // future: dual signature

export interface SigningCapabilities {
  scheme: SigningScheme;
  threshold: boolean; // produced via threshold protocol or M-of-N multisig (no single party)
  postQuantum: boolean; // resistant to known quantum attacks
  schemeVersion: number; // monotonic version for migration tracking
}

export interface SigningProvider {
  capabilities(): SigningCapabilities;
  /** Sign a raw message digest. */
  sign(message: Uint8Array): Promise<Uint8Array>;
  /** Verify a signature against the provider's public key. */
  verify(message: Uint8Array, signature: Uint8Array): Promise<boolean>;
  /** Get the public verification material. */
  publicKey(): Uint8Array;
}

// ──────────────────────────────────────────────────────────────────────────────
// EncryptionProvider — used for envelope encryption (recovery shares, backups,
// inter-party messages).
// ──────────────────────────────────────────────────────────────────────────────

export type EncryptionScheme =
  | 'aes-256-gcm' // symmetric AEAD
  | 'ml-kem-768+aes-256-gcm' // PQ KEM + AEAD envelope
  | 'hybrid-x25519-ml-kem-768'; // hybrid classical+PQ KEM

export interface EncryptionCapabilities {
  scheme: EncryptionScheme;
  postQuantum: boolean;
  schemeVersion: number;
}

export interface EncryptionProvider {
  capabilities(): EncryptionCapabilities;
  /** Encrypt a plaintext to the provider's public encryption material. */
  encrypt(plaintext: Uint8Array, info?: string): Promise<Uint8Array>;
  /** Decrypt a ciphertext using the provider's secret material. */
  decrypt(ciphertext: Uint8Array, info?: string): Promise<Uint8Array>;
}

// ──────────────────────────────────────────────────────────────────────────────
// ChainAdapter — abstracts the target chain so the same treasury logic can
// drive Solana today and Ethereum / Bitcoin tomorrow.
// ──────────────────────────────────────────────────────────────────────────────

export type ChainId = 'solana-devnet' | 'solana-mainnet' | 'ethereum-sepolia' | 'ethereum-mainnet';

export interface ChainAdapter {
  chainId(): ChainId;
  /** Wallet/treasury address derived from the signing provider's public key. */
  address(): string;
  /** Get the current SOL/ETH/etc balance in native units. */
  balance(address: string): Promise<bigint>;
  /** Build an unsigned transaction (chain-specific encoding). */
  buildTransfer(to: string, amount: bigint): Promise<Uint8Array>;
  /** Submit a signed transaction to the chain, return the chain's tx id. */
  submit(signedTx: Uint8Array): Promise<string>;
}

// ──────────────────────────────────────────────────────────────────────────────
// MultisigProvider — M-of-N custody of the treasury. The UI talks to this
// interface only; today's implementation is SquadsMultisigAdapter (Squads v4).
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Something that can sign a Solana transaction for one member: a browser
 * wallet (wallet-adapter `signTransaction`) or, in scripts and tests, a local
 * keypair (see `keypairSigner`).
 */
export interface TransactionSigner<Tx = unknown> {
  /** Member's Solana public key (base58). */
  address(): string;
  signTransaction(tx: Tx): Promise<Tx>;
}

export interface MultisigConfig {
  /** Member public keys (base58). */
  members: string[];
  /** Approvals required (M). */
  threshold: number;
  /** Delay between approval and execution, in seconds. Omitted means the SDK default. */
  timeLockSeconds?: number;
}

/** Configuration as read from the chain, never from caller input. */
export interface OnChainMultisigConfig extends MultisigConfig {
  /** Members allowed to vote (base58). */
  voters: string[];
  /** Index of the last transaction created in the multisig. */
  transactionIndex: bigint;
  /** Delay between approval and execution, in seconds, as stored on chain. */
  timeLockSeconds: number;
}

export interface CreatedMultisig {
  multisigAddress: string;
  createKey: string;
  /** The stable treasury address (vault PDA). */
  vaultAddress: string;
  programId: string;
  signature: string;
}

export type MultisigProposalStatus =
  'none' | 'draft' | 'active' | 'rejected' | 'approved' | 'executing' | 'executed' | 'cancelled';

export interface MultisigProposalInfo {
  transactionIndex: bigint;
  status: MultisigProposalStatus;
  /** Members whose approval is recorded on chain (base58). */
  approvals: string[];
  /** Threshold read from the on-chain multisig account. */
  threshold: number;
  /** Unix seconds at which the proposal was approved. Set only when the status is `approved`. */
  approvedAt?: number;
}

export interface ProposedTransfer {
  transactionIndex: bigint;
  /** SHA-256 over the canonical encoding of the wrapped transaction message. */
  instructionHash: Uint8Array;
  signature: string;
}

export interface MultisigProvider {
  chainId(): ChainId;
  /** Public key (base58) of the member who signs through this provider. */
  signerAddress(): string;
  /** Create a new multisig; the signer pays and becomes the creator. */
  createMultisig(config: MultisigConfig): Promise<CreatedMultisig>;
  /** Multisig account address. Throws if no multisig is attached. */
  multisigAddress(): string;
  /** The treasury address (vault PDA). Throws if no multisig is attached. */
  vaultAddress(): string;
  /** Members, voters and threshold as stored on chain. */
  readConfig(): Promise<OnChainMultisigConfig>;
  /** Create a vault transaction for a native SOL transfer plus its proposal. */
  proposeTransfer(to: string, lamports: bigint): Promise<ProposedTransfer>;
  /** Instruction hash of an existing vault transaction, read from chain. */
  instructionHash(transactionIndex: bigint): Promise<Uint8Array>;
  /** Approve a proposal with the signer's on-chain vote. */
  approve(transactionIndex: bigint): Promise<string>;
  /** Proposal status and approvals, read from chain. */
  proposalInfo(transactionIndex: bigint): Promise<MultisigProposalInfo>;
  /** Execute an approved vault transaction. */
  execute(transactionIndex: bigint): Promise<string>;
}

// ──────────────────────────────────────────────────────────────────────────────
// Versioned envelope wrapper — every persisted/wire-shipped artifact carries
// scheme metadata so migrations stay graceful.
// ──────────────────────────────────────────────────────────────────────────────

export interface VersionedArtifact<T> {
  schemeVersion: number;
  scheme: string;
  payload: T;
  createdAt: number;
}

export function wrap<T>(scheme: string, schemeVersion: number, payload: T): VersionedArtifact<T> {
  return {
    schemeVersion,
    scheme,
    payload,
    createdAt: Date.now(),
  };
}
