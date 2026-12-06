import { describe, it, expect } from 'vitest';
import {
  generateRecoveryShares,
  combineRecoveryShares,
  encryptRecoveryShare,
  decryptRecoveryShare,
  shareToQrString,
  shareFromQrString,
  shareToFileBlob,
  shareFromFileBlob,
  RECOVERY_SCHEME_VERSION,
} from './recovery';
import { generateMlKemKeypair } from './pq-crypto';

describe('generateRecoveryShares / combineRecoveryShares', () => {
  it('round-trips a secret with exact threshold shares', () => {
    const secret = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const shares = generateRecoveryShares(secret, 5, 3);
    expect(shares).toHaveLength(5);

    // Reconstruct with exactly threshold shares
    const reconstructed = combineRecoveryShares([shares[0], shares[2], shares[4]]);
    expect(reconstructed).toEqual(secret);
  });

  it('round-trips with all shares', () => {
    const secret = new TextEncoder().encode('hello world');
    const shares = generateRecoveryShares(secret, 3, 2);
    const reconstructed = combineRecoveryShares(shares);
    expect(new TextDecoder().decode(reconstructed)).toBe('hello world');
  });

  it('fails with fewer than threshold shares', () => {
    const secret = new Uint8Array([42, 99, 128, 255, 0, 11]);
    const shares = generateRecoveryShares(secret, 5, 3);
    // Using only 2 shares — result should NOT match original
    const bad = combineRecoveryShares([shares[0], shares[1]]);
    expect(bad).not.toEqual(secret);
  });

  it('rejects invalid parameters', () => {
    expect(() => generateRecoveryShares(new Uint8Array([1]), 3, 1)).toThrow('threshold must be at least 2');
    expect(() => generateRecoveryShares(new Uint8Array([1]), 2, 3)).toThrow('totalShares must be >= threshold');
    expect(() => generateRecoveryShares(new Uint8Array(0), 3, 2)).toThrow('secret must not be empty');
  });

  it('rejects combining with fewer than 2 shares', () => {
    expect(() => combineRecoveryShares([new Uint8Array([1, 2])])).toThrow('at least 2 shares required');
  });

  it('rejects mismatched share lengths', () => {
    expect(() =>
      combineRecoveryShares([new Uint8Array([1, 2, 3]), new Uint8Array([1, 2])]),
    ).toThrow('all shares must have the same length');
  });

  it('handles a large secret (ML-DSA key size)', () => {
    const secret = new Uint8Array(4032);
    for (let i = 0; i < secret.length; i++) secret[i] = i % 256;
    const shares = generateRecoveryShares(secret, 5, 3);
    const reconstructed = combineRecoveryShares([shares[0], shares[1], shares[3]]);
    expect(reconstructed).toEqual(secret);
  });
});

describe('encryptRecoveryShare / decryptRecoveryShare', () => {
  it('round-trips through ML-KEM envelope', async () => {
    const recipient = generateMlKemKeypair();
    const secret = new TextEncoder().encode('my recovery secret');
    const shares = generateRecoveryShares(secret, 3, 2);

    const envelope = await encryptRecoveryShare(
      shares[0],
      1,
      3,
      2,
      recipient.publicKey,
      'Backup Contact A',
    );

    expect(envelope.schemeVersion).toBe(RECOVERY_SCHEME_VERSION);
    expect(envelope.shareIndex).toBe(1);
    expect(envelope.totalShares).toBe(3);
    expect(envelope.threshold).toBe(2);
    expect(envelope.contactLabel).toBe('Backup Contact A');
    expect(envelope.checksum).toHaveLength(8); // 4 bytes hex = 8 chars

    const decrypted = await decryptRecoveryShare(envelope, recipient.secretKey);
    expect(decrypted).toEqual(shares[0]);
  });

  it('rejects tampered envelope ciphertext', async () => {
    const recipient = generateMlKemKeypair();
    const secret = new TextEncoder().encode('tamper test');
    const shares = generateRecoveryShares(secret, 3, 2);

    const envelope = await encryptRecoveryShare(
      shares[0],
      1,
      3,
      2,
      recipient.publicKey,
      'Test',
    );

    // Tamper ciphertext
    envelope.envelope.ciphertext = envelope.envelope.ciphertext.slice(0, -2) + '00';

    await expect(decryptRecoveryShare(envelope, recipient.secretKey)).rejects.toThrow();
  });

  it('rejects wrong recipient key', async () => {
    const recipient = generateMlKemKeypair();
    const wrongRecipient = generateMlKemKeypair();
    const secret = new TextEncoder().encode('wrong key test');
    const shares = generateRecoveryShares(secret, 3, 2);

    const envelope = await encryptRecoveryShare(
      shares[0],
      1,
      3,
      2,
      recipient.publicKey,
      'Test',
    );

    await expect(decryptRecoveryShare(envelope, wrongRecipient.secretKey)).rejects.toThrow();
  });
});

describe('shareToQrString / shareFromQrString', () => {
  it('round-trips a recovery envelope', async () => {
    const recipient = generateMlKemKeypair();
    const secret = new TextEncoder().encode('qr test');
    const shares = generateRecoveryShares(secret, 3, 2);

    const envelope = await encryptRecoveryShare(
      shares[0],
      1,
      3,
      2,
      recipient.publicKey,
      'QR Contact',
    );

    const qrString = shareToQrString(envelope);
    const restored = shareFromQrString(qrString);

    expect(restored.schemeVersion).toBe(envelope.schemeVersion);
    expect(restored.shareIndex).toBe(envelope.shareIndex);
    expect(restored.checksum).toBe(envelope.checksum);
    expect(restored.envelope.v).toBe(envelope.envelope.v);

    const decrypted = await decryptRecoveryShare(restored, recipient.secretKey);
    expect(decrypted).toEqual(shares[0]);
  });

  it('rejects invalid hex', () => {
    expect(() => shareFromQrString('not-hex')).toThrow();
  });
});

describe('shareToFileBlob / shareFromFileBlob', () => {
  it('round-trips through JSON blob', async () => {
    const recipient = generateMlKemKeypair();
    const secret = new TextEncoder().encode('file test');
    const shares = generateRecoveryShares(secret, 3, 2);

    const envelope = await encryptRecoveryShare(
      shares[0],
      1,
      3,
      2,
      recipient.publicKey,
      'File Contact',
    );

    const blob = shareToFileBlob(envelope);
    const restored = await shareFromFileBlob(blob);

    expect(restored.schemeVersion).toBe(envelope.schemeVersion);
    expect(restored.shareIndex).toBe(envelope.shareIndex);

    const decrypted = await decryptRecoveryShare(restored, recipient.secretKey);
    expect(decrypted).toEqual(shares[0]);
  });

  it('rejects invalid JSON blob', async () => {
    const blob = new Blob(['not json'], { type: 'application/json' });
    await expect(shareFromFileBlob(blob)).rejects.toThrow();
  });
});
