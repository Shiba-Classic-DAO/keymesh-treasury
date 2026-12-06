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
  threshold: boolean; // produced via threshold protocol (no single party)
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
