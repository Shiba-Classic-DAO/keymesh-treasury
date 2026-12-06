/**
 * Post-Quantum crypto primitives for KEYMESH Treasury.
 *
 * What's covered by PQ here:
 *   - Storage encryption: AES-256-GCM (quantum-resistant: Grover only halves
 *     effective security, 128-bit symmetric is well beyond reach).
 *   - Key encapsulation: ML-KEM-768 (NIST FIPS 203) for wrapping symmetric keys
 *     in backups, recovery shares, inter-party communication.
 *   - Signatures: ML-DSA-65 (NIST FIPS 204) for off-chain attestations like
 *     approval records, recovery share signatures, treasury metadata.
 *   - KDF: HKDF-SHA-256 (PQ-safe under Grover).
 *
 * What's NOT covered by PQ here (and why):
 *   - On-chain Solana signatures, including every Squads v4 multisig approval:
 *     Ed25519 (the chain requires it; not PQ-resistant, and Solana has no PQ
 *     signature scheme yet). ML-DSA approval attestations sit next to them
 *     as provable records, they do not replace them.
 *
 * The architecture is "PQ-hardened" — everything we control is PQ today,
 * everything bound to chain primitives waits for the chains to migrate.
 */

import { ml_kem768 } from '@noble/post-quantum/ml-kem';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa';
import { sha256 } from '@noble/hashes/sha2';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils';

// ──────────────────────────────────────────────────────────────────────────────
// AES-256-GCM (WebCrypto-backed)
// ──────────────────────────────────────────────────────────────────────────────

export async function aesGcmEncrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array }> {
  if (key.length !== 32) throw new Error('AES-256 requires 32-byte key');
  const iv = randomBytes(12);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource | undefined },
    cryptoKey,
    plaintext as BufferSource,
  );
  return { ciphertext: new Uint8Array(ct), iv };
}

export async function aesGcmDecrypt(
  key: Uint8Array,
  ciphertext: Uint8Array,
  iv: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  if (key.length !== 32) throw new Error('AES-256 requires 32-byte key');
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource | undefined },
    cryptoKey,
    ciphertext as BufferSource,
  );
  return new Uint8Array(pt);
}

// ──────────────────────────────────────────────────────────────────────────────
// ML-KEM-768 (NIST FIPS 203) — wraps a 32-byte AES key
// ──────────────────────────────────────────────────────────────────────────────

export interface MlKemKeypair {
  publicKey: Uint8Array; // 1184 bytes
  secretKey: Uint8Array; // 2400 bytes
}

export function generateMlKemKeypair(): MlKemKeypair {
  const seed = randomBytes(64);
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  return { publicKey, secretKey };
}

/**
 * Encapsulate a fresh shared secret under a recipient public key.
 * Returns the ciphertext (for transmission) and the shared secret (32 bytes,
 * use directly as AES-256 key or feed into HKDF).
 */
export function mlKemEncapsulate(recipientPublicKey: Uint8Array): {
  ciphertext: Uint8Array; // 1088 bytes
  sharedSecret: Uint8Array; // 32 bytes
} {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(recipientPublicKey);
  return { ciphertext: cipherText, sharedSecret };
}

/**
 * Decapsulate a ciphertext with the recipient's secret key, recovering the
 * 32-byte shared secret.
 */
export function mlKemDecapsulate(
  ciphertext: Uint8Array,
  recipientSecretKey: Uint8Array,
): Uint8Array {
  return ml_kem768.decapsulate(ciphertext, recipientSecretKey);
}

// ──────────────────────────────────────────────────────────────────────────────
// ML-DSA-65 (NIST FIPS 204) — off-chain signatures
// ──────────────────────────────────────────────────────────────────────────────

export interface MlDsaKeypair {
  publicKey: Uint8Array; // 1952 bytes
  secretKey: Uint8Array; // 4032 bytes
}

export function generateMlDsaKeypair(): MlDsaKeypair {
  const seed = randomBytes(32);
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { publicKey, secretKey };
}

export function mlDsaSign(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  return ml_dsa65.sign(secretKey, message);
}

export function mlDsaVerify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    return ml_dsa65.verify(publicKey, message, signature);
  } catch {
    return false;
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// HKDF-SHA-256 — domain-separated key derivation
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Derive a key from an input keying material using HKDF-SHA-256.
 *
 * Use this whenever you need a context-bound key, e.g.:
 *   - storage key = HKDF(masterKey, salt="storage", info="treasury-state")
 *   - tag key     = HKDF(masterKey, salt="tags",    info="approval-records")
 */
export function deriveKey(
  ikm: Uint8Array,
  options: { salt?: Uint8Array; info: string; length?: number },
): Uint8Array {
  const length = options.length ?? 32;
  const info = new TextEncoder().encode(options.info);
  return hkdf(sha256, ikm, options.salt, info, length);
}

// ──────────────────────────────────────────────────────────────────────────────
// hex / bytes helpers (re-exported for convenience)
// ──────────────────────────────────────────────────────────────────────────────

export { bytesToHex, hexToBytes, randomBytes };

export function toHex(b: Uint8Array): string {
  return bytesToHex(b);
}

export function fromHex(h: string): Uint8Array {
  return hexToBytes(h);
}

// ──────────────────────────────────────────────────────────────────────────────
// versioned envelopes — every persisted artifact carries its scheme version
// so future PQ migrations are graceful.
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Schema version for persisted PQ-encrypted blobs. Bump when changing the
 * primitive choice (e.g. moving from ML-KEM-768 to a future ML-KEM-1024 or a
 * hybrid scheme). Old envelopes remain decryptable by inspecting the version.
 */
export const PQ_ENVELOPE_VERSION = 1;

export interface PqEnvelope {
  v: number; // PQ_ENVELOPE_VERSION
  kem: 'ml-kem-768'; // KEM scheme
  cipher: 'aes-256-gcm'; // AEAD scheme
  kdf: 'hkdf-sha256'; // KDF scheme
  kemCiphertext: string; // hex: KEM-wrapped shared secret
  iv: string; // hex: AES-GCM IV (12 bytes)
  ciphertext: string; // hex: AES-GCM ciphertext (includes 16-byte tag)
  info: string; // domain separation label
}

/**
 * Seal a plaintext to a recipient's ML-KEM public key.
 * The recipient can later open() the envelope with their ML-KEM secret key.
 */
export async function sealToRecipient(
  recipientPublicKey: Uint8Array,
  plaintext: Uint8Array,
  info = 'keymesh-treasury/v1/envelope',
): Promise<PqEnvelope> {
  const { ciphertext: kemCt, sharedSecret } = mlKemEncapsulate(recipientPublicKey);
  const aesKey = deriveKey(sharedSecret, {
    info,
    length: 32,
  });
  const { ciphertext, iv } = await aesGcmEncrypt(aesKey, plaintext, new TextEncoder().encode(info));
  return {
    v: PQ_ENVELOPE_VERSION,
    kem: 'ml-kem-768',
    cipher: 'aes-256-gcm',
    kdf: 'hkdf-sha256',
    kemCiphertext: toHex(kemCt),
    iv: toHex(iv),
    ciphertext: toHex(ciphertext),
    info,
  };
}

export async function openEnvelope(
  recipientSecretKey: Uint8Array,
  envelope: PqEnvelope,
): Promise<Uint8Array> {
  if (envelope.v !== PQ_ENVELOPE_VERSION) {
    throw new Error(`unsupported envelope version ${envelope.v}; migration required`);
  }
  const sharedSecret = mlKemDecapsulate(fromHex(envelope.kemCiphertext), recipientSecretKey);
  const aesKey = deriveKey(sharedSecret, {
    info: envelope.info,
    length: 32,
  });
  return aesGcmDecrypt(
    aesKey,
    fromHex(envelope.ciphertext),
    fromHex(envelope.iv),
    new TextEncoder().encode(envelope.info),
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// HMAC convenience for integrity tags on non-AEAD use cases
// ──────────────────────────────────────────────────────────────────────────────

export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha256, key, data);
}
