import { describe, it, expect } from 'vitest';
import {
  generateMlKemKeypair,
  generateMlDsaKeypair,
  mlDsaSign,
  mlDsaVerify,
  sealToRecipient,
  openEnvelope,
  deriveKey,
  toHex,
  fromHex,
  aesGcmEncrypt,
  aesGcmDecrypt,
  PQ_ENVELOPE_VERSION,
  randomBytes,
} from './pq-crypto';

describe('aesGcmEncrypt / aesGcmDecrypt', () => {
  it('round-trips plaintext', async () => {
    const key = randomBytes(32);
    const plaintext = new TextEncoder().encode('hello world');
    const { ciphertext, iv } = await aesGcmEncrypt(key, plaintext);
    const decrypted = await aesGcmDecrypt(key, ciphertext, iv);
    expect(new TextDecoder().decode(decrypted)).toBe('hello world');
  });

  it('fails with wrong key', async () => {
    const key = randomBytes(32);
    const wrongKey = randomBytes(32);
    const plaintext = new TextEncoder().encode('secret');
    const { ciphertext, iv } = await aesGcmEncrypt(key, plaintext);
    await expect(aesGcmDecrypt(wrongKey, ciphertext, iv)).rejects.toThrow();
  });
});

describe('ML-KEM-768 envelope', () => {
  it('round-trips through seal and open', async () => {
    const recipient = generateMlKemKeypair();
    const message = new TextEncoder().encode('quantum safe');
    const envelope = await sealToRecipient(recipient.publicKey, message);

    expect(envelope.v).toBe(PQ_ENVELOPE_VERSION);
    expect(envelope.kem).toBe('ml-kem-768');
    expect(envelope.cipher).toBe('aes-256-gcm');

    const opened = await openEnvelope(recipient.secretKey, envelope);
    expect(new TextDecoder().decode(opened)).toBe('quantum safe');
  });

  it('rejects tampered ciphertext', async () => {
    const recipient = generateMlKemKeypair();
    const envelope = await sealToRecipient(recipient.publicKey, new TextEncoder().encode('test'));
    const tampered = {
      ...envelope,
      ciphertext: toHex(fromHex(envelope.ciphertext).map((b, i) => (i === 0 ? b ^ 0xff : b))),
    };
    await expect(openEnvelope(recipient.secretKey, tampered)).rejects.toThrow();
  });
});

describe('ML-DSA-65', () => {
  it('signs and verifies', () => {
    const signer = generateMlDsaKeypair();
    const msg = new TextEncoder().encode('approval record at epoch 0');
    const sig = mlDsaSign(signer.secretKey, msg);
    expect(mlDsaVerify(signer.publicKey, msg, sig)).toBe(true);
  });

  it('rejects tampered signature', () => {
    const signer = generateMlDsaKeypair();
    const msg = new TextEncoder().encode('approval record at epoch 0');
    const sig = mlDsaSign(signer.secretKey, msg);
    const tampered = new Uint8Array(sig);
    tampered[0] ^= 0xff;
    expect(mlDsaVerify(signer.publicKey, msg, tampered)).toBe(false);
  });

  it('rejects wrong message', () => {
    const signer = generateMlDsaKeypair();
    const sig = mlDsaSign(signer.secretKey, new TextEncoder().encode('msg-a'));
    expect(mlDsaVerify(signer.publicKey, new TextEncoder().encode('msg-b'), sig)).toBe(false);
  });
});

describe('deriveKey', () => {
  it('produces deterministic output for same inputs', () => {
    const ikm = randomBytes(32);
    const salt = randomBytes(16);
    const a = deriveKey(ikm, { salt, info: 'test', length: 32 });
    const b = deriveKey(ikm, { salt, info: 'test', length: 32 });
    expect(toHex(a)).toBe(toHex(b));
  });

  it('produces different output for different info strings', () => {
    const ikm = randomBytes(32);
    const a = deriveKey(ikm, { info: 'a', length: 32 });
    const b = deriveKey(ikm, { info: 'b', length: 32 });
    expect(toHex(a)).not.toBe(toHex(b));
  });
});

describe('helpers', () => {
  it('toHex / fromHex round-trip', () => {
    const bytes = randomBytes(16);
    expect(fromHex(toHex(bytes))).toEqual(bytes);
  });

  it('randomBytes produces different values', () => {
    const a = randomBytes(32);
    const b = randomBytes(32);
    expect(toHex(a)).not.toBe(toHex(b));
  });
});
