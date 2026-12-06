/**
 * Recovery share generation and cold storage export.
 *
 * Uses Shamir's Secret Sharing over GF(2^8) to split a secret into N shares
 * with threshold M. Each share is encrypted to a recovery contact's ML-KEM
 * public key before export (file, QR, printable string).
 *
 * The envelope format reuses the existing PqEnvelope from pq-crypto.ts so
 * that recovery shares benefit from the same PQ-hardened encryption.
 */

import {
  sealToRecipient,
  openEnvelope,
  toHex,
  fromHex,
  randomBytes,
  type PqEnvelope,
} from './pq-crypto';

// ──────────────────────────────────────────────────────────────────────────────
// GF(2^8) arithmetic — AES irreducible polynomial x^8 + x^4 + x^3 + x + 1
// ──────────────────────────────────────────────────────────────────────────────

const IRREDUCIBLE_POLY = 0x11b;

function gfMul(a: number, b: number): number {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) result ^= a;
    const highBit = a & 0x80;
    a <<= 1;
    if (highBit) a ^= IRREDUCIBLE_POLY & 0xff;
    b >>= 1;
  }
  return result & 0xff;
}

function gfPow(base: number, exp: number): number {
  let result = 1;
  let b = base;
  let e = exp;
  while (e > 0) {
    if (e & 1) result = gfMul(result, b);
    b = gfMul(b, b);
    e >>= 1;
  }
  return result;
}

// ──────────────────────────────────────────────────────────────────────────────
// Shamir's Secret Sharing over GF(2^8)
// ──────────────────────────────────────────────────────────────────────────────

function evaluatePolynomial(coeffs: Uint8Array, x: number): number {
  let result = 0;
  // Horner's method in reverse (lowest degree first)
  for (let i = coeffs.length - 1; i >= 0; i--) {
    result = gfMul(result, x) ^ coeffs[i];
  }
  return result;
}

/**
 * Split a secret into `totalShares` shares with a `threshold` required to
 * reconstruct. Returns an array of [x, y] pairs where x is the share index
 * (1-based) and y is the share value (same length as secret).
 */
export function generateRecoveryShares(
  secret: Uint8Array,
  totalShares: number,
  threshold: number,
): Uint8Array[] {
  if (threshold < 2) throw new Error('threshold must be at least 2');
  if (totalShares < threshold) throw new Error('totalShares must be >= threshold');
  if (secret.length === 0) throw new Error('secret must not be empty');

  // For each byte position, build a random polynomial of degree threshold-1
  // where the constant term is secret[i].
  const shares: Uint8Array[] = [];
  for (let s = 1; s <= totalShares; s++) {
    shares.push(new Uint8Array(secret.length + 1));
    shares[s - 1][0] = s; // x-coordinate
  }

  for (let i = 0; i < secret.length; i++) {
    const coeffs = new Uint8Array(threshold);
    coeffs[0] = secret[i];
    for (let j = 1; j < threshold; j++) {
      coeffs[j] = randomBytes(1)[0];
    }

    for (let s = 1; s <= totalShares; s++) {
      shares[s - 1][i + 1] = evaluatePolynomial(coeffs, s);
    }
  }

  return shares;
}

/**
 * Reconstruct the original secret from `shares`. At least `threshold`
 * shares from the same split must be provided.
 */
export function combineRecoveryShares(shares: Uint8Array[]): Uint8Array {
  if (shares.length < 2) throw new Error('at least 2 shares required');
  const length = shares[0].length - 1;
  if (length <= 0) throw new Error('invalid share length');
  if (!shares.every((s) => s.length === shares[0].length)) {
    throw new Error('all shares must have the same length');
  }

  const secret = new Uint8Array(length);

  for (let i = 0; i < length; i++) {
    // Lagrange interpolation at x = 0 to recover the constant term
    let sum = 0;
    for (let j = 0; j < shares.length; j++) {
      const xj = shares[j][0];
      let numerator = 1;
      let denominator = 1;
      for (let k = 0; k < shares.length; k++) {
        if (j === k) continue;
        const xk = shares[k][0];
        numerator = gfMul(numerator, xk);
        denominator = gfMul(denominator, xj ^ xk);
      }
      sum ^= gfMul(shares[j][i + 1], gfMul(numerator, gfPow(denominator, 254)));
    }
    secret[i] = sum;
  }

  return secret;
}

// ──────────────────────────────────────────────────────────────────────────────
// Recovery envelope types
// ──────────────────────────────────────────────────────────────────────────────

export interface RecoveryShareEnvelope {
  /** Scheme version for future migrations. */
  schemeVersion: number;
  /** Which share this is (1-based). */
  shareIndex: number;
  /** Total shares originally generated. */
  totalShares: number;
  /** Threshold required for reconstruction. */
  threshold: number;
  /** Human-readable label for the recovery contact. */
  contactLabel: string;
  /** ML-KEM-encrypted share payload. */
  envelope: PqEnvelope;
  /** Hex-encoded share checksum (SHA-256 first 4 bytes) for integrity. */
  checksum: string;
  /** Creation timestamp (epoch ms). */
  createdAt: number;
}

export const RECOVERY_SCHEME_VERSION = 1;

// ──────────────────────────────────────────────────────────────────────────────
// Recovery share encryption / decryption
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Encrypt a single recovery share to a recovery contact's ML-KEM public key.
 */
export async function encryptRecoveryShare(
  share: Uint8Array,
  shareIndex: number,
  totalShares: number,
  threshold: number,
  recipientPublicKey: Uint8Array,
  contactLabel: string,
): Promise<RecoveryShareEnvelope> {
  const digest = await crypto.subtle.digest('SHA-256', share as BufferSource);
  const checksum = toHex(new Uint8Array(digest).slice(0, 4));
  const envelope = await sealToRecipient(
    recipientPublicKey,
    share,
    'keymesh-treasury/v1/recovery-share',
  );
  return {
    schemeVersion: RECOVERY_SCHEME_VERSION,
    shareIndex,
    totalShares,
    threshold,
    contactLabel,
    envelope,
    checksum,
    createdAt: Date.now(),
  };
}

/**
 * Decrypt a recovery share envelope with the recipient's ML-KEM secret key.
 * Verifies the checksum before returning.
 */
export async function decryptRecoveryShare(
  envelope: RecoveryShareEnvelope,
  recipientSecretKey: Uint8Array,
): Promise<Uint8Array> {
  if (envelope.schemeVersion !== RECOVERY_SCHEME_VERSION) {
    throw new Error(`unsupported recovery scheme version ${envelope.schemeVersion}`);
  }
  const share = await openEnvelope(recipientSecretKey, envelope.envelope);
  const digest = await crypto.subtle.digest('SHA-256', share as BufferSource);
  const computed = toHex(new Uint8Array(digest).slice(0, 4));
  if (computed !== envelope.checksum) {
    throw new Error('recovery share checksum mismatch — data may be corrupted');
  }
  return share;
}

// ──────────────────────────────────────────────────────────────────────────────
// Export / import format helpers
// ──────────────────────────────────────────────────────────────────────────────

/** Encode a RecoveryShareEnvelope to a compact printable string (hex). */
export function shareToQrString(envelope: RecoveryShareEnvelope): string {
  const json = JSON.stringify(envelope);
  const encoded = new TextEncoder().encode(json);
  return toHex(encoded);
}

/** Decode a printable string back to a RecoveryShareEnvelope. */
export function shareFromQrString(hex: string): RecoveryShareEnvelope {
  const decoded = fromHex(hex);
  const json = new TextDecoder().decode(decoded);
  const parsed = JSON.parse(json);
  if (
    typeof parsed.schemeVersion !== 'number' ||
    typeof parsed.shareIndex !== 'number' ||
    typeof parsed.totalShares !== 'number' ||
    typeof parsed.threshold !== 'number' ||
    typeof parsed.contactLabel !== 'string' ||
    typeof parsed.checksum !== 'string' ||
    typeof parsed.createdAt !== 'number' ||
    !parsed.envelope ||
    typeof parsed.envelope.v !== 'number'
  ) {
    throw new Error('invalid recovery share envelope format');
  }
  return parsed as RecoveryShareEnvelope;
}

/** Create a JSON File Blob from a RecoveryShareEnvelope for download. */
export function shareToFileBlob(envelope: RecoveryShareEnvelope): Blob {
  const json = JSON.stringify(envelope, null, 2);
  return new Blob([json], { type: 'application/json' });
}

/** Parse a RecoveryShareEnvelope from a JSON Blob or string. */
export async function shareFromFileBlob(blob: Blob): Promise<RecoveryShareEnvelope> {
  const text = await blob.text();
  const parsed = JSON.parse(text);
  if (
    typeof parsed.schemeVersion !== 'number' ||
    typeof parsed.shareIndex !== 'number' ||
    typeof parsed.totalShares !== 'number' ||
    typeof parsed.threshold !== 'number' ||
    typeof parsed.contactLabel !== 'string' ||
    typeof parsed.checksum !== 'string' ||
    typeof parsed.createdAt !== 'number' ||
    !parsed.envelope ||
    typeof parsed.envelope.v !== 'number'
  ) {
    throw new Error('invalid recovery share envelope format');
  }
  return parsed as RecoveryShareEnvelope;
}
