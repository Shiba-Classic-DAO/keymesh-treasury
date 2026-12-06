// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { Keypair } from '@solana/web3.js';
import {
  approveWithAttestation,
  encodeApprovalSubject,
  signApprovalAttestation,
  verifyApprovalAttestation,
  verifyApprovalQuorum,
  verifyOnChainApprovalQuorum,
  type ApprovalSubject,
} from './approval-attestation';
import { generateMlDsaKeypair, toHex, fromHex } from './pq-crypto';
import type { ApprovalRecord, Member } from './treasury';
import type { MultisigProvider } from './abstractions';

const subject: ApprovalSubject = {
  multisigAddress: Keypair.generate().publicKey.toBase58(),
  transactionIndex: 7n,
  instructionHash: new Uint8Array(32).fill(0xab),
};

describe('approval attestation encoding', () => {
  it('is fixed-size binary with the tx index as u64 little endian', () => {
    const a = encodeApprovalSubject(subject);
    const b = encodeApprovalSubject({ ...subject, transactionIndex: 8n });
    expect(a.length).toBe(b.length);
    const domainLen = a.length - 1 - 32 - 8 - 32;
    const view = new DataView(a.buffer, a.byteOffset);
    expect(view.getBigUint64(domainLen + 1 + 32, true)).toBe(7n);
  });

  it('rejects a short instruction hash and a negative index', () => {
    expect(() =>
      encodeApprovalSubject({ ...subject, instructionHash: new Uint8Array(31) }),
    ).toThrow();
    expect(() => encodeApprovalSubject({ ...subject, transactionIndex: -1n })).toThrow();
  });
});

describe('ML-DSA approval attestation', () => {
  const member = generateMlDsaKeypair();

  it('verifies a valid attestation', () => {
    const sig = signApprovalAttestation(member.secretKey, subject);
    expect(verifyApprovalAttestation(member.publicKey, subject, sig)).toBe(true);
  });

  it('rejects a tampered signature', () => {
    const sig = signApprovalAttestation(member.secretKey, subject);
    sig[10] ^= 0xff;
    expect(verifyApprovalAttestation(member.publicKey, subject, sig)).toBe(false);
  });

  it('rejects a tampered subject (index, hash or multisig)', () => {
    const sig = signApprovalAttestation(member.secretKey, subject);
    expect(
      verifyApprovalAttestation(member.publicKey, { ...subject, transactionIndex: 8n }, sig),
    ).toBe(false);
    const hash = new Uint8Array(subject.instructionHash);
    hash[0] ^= 1;
    expect(
      verifyApprovalAttestation(member.publicKey, { ...subject, instructionHash: hash }, sig),
    ).toBe(false);
    expect(
      verifyApprovalAttestation(
        member.publicKey,
        { ...subject, multisigAddress: Keypair.generate().publicKey.toBase58() },
        sig,
      ),
    ).toBe(false);
  });

  it('rejects a signature checked against the wrong key', () => {
    const sig = signApprovalAttestation(member.secretKey, subject);
    const other = generateMlDsaKeypair();
    expect(verifyApprovalAttestation(other.publicKey, subject, sig)).toBe(false);
  });
});

describe('verifyApprovalQuorum', () => {
  const keys = [0, 1, 2].map(() => ({
    sol: Keypair.generate().publicKey.toBase58(),
    pq: generateMlDsaKeypair(),
  }));
  const registry: Member[] = keys.map((k, i) => ({
    solanaPubkey: k.sol,
    label: `m${i}`,
    pqPublicKey: toHex(k.pq.publicKey),
    joinedAt: 0,
  }));
  const record = (i: number, s: ApprovalSubject = subject): ApprovalRecord => ({
    memberPubkey: keys[i]!.sol,
    signature: 'onchain-sig',
    signedAt: 0,
    pqSignature: toHex(signApprovalAttestation(keys[i]!.pq.secretKey, s)),
  });
  const onChain = { voters: keys.map((k) => k.sol), threshold: 2 };

  it('meets a 2-of-3 quorum with two valid attestations and counts duplicates once', () => {
    const res = verifyApprovalQuorum([record(0), record(0), record(1)], subject, onChain, registry);
    expect(res.attested).toHaveLength(2);
    expect(res.met).toBe(true);
  });

  it('takes the threshold from the on-chain config', () => {
    const res = verifyApprovalQuorum(
      [record(0), record(1)],
      subject,
      { ...onChain, threshold: 3 },
      registry,
    );
    expect(res.met).toBe(false);
  });

  it('ignores members who are not on-chain voters', () => {
    const res = verifyApprovalQuorum(
      [record(0), record(1)],
      subject,
      { voters: [keys[0]!.sol], threshold: 2 },
      registry,
    );
    expect(res.attested).toEqual([keys[0]!.sol]);
    expect(res.met).toBe(false);
  });

  it('ignores the ML-DSA key a record brings with it', () => {
    const attacker = generateMlDsaKeypair();
    const forged: ApprovalRecord = {
      memberPubkey: keys[1]!.sol,
      signature: 'x',
      signedAt: 0,
      pqPublicKey: toHex(attacker.publicKey),
      pqSignature: toHex(signApprovalAttestation(attacker.secretKey, subject)),
    };
    const res = verifyApprovalQuorum([record(0), forged], subject, onChain, registry);
    expect(res.attested).toEqual([keys[0]!.sol]);
    expect(res.met).toBe(false);
  });

  it('does not count an attestation for another transaction', () => {
    const res = verifyApprovalQuorum(
      [record(0), record(1, { ...subject, transactionIndex: 99n })],
      subject,
      onChain,
      registry,
    );
    expect(res.met).toBe(false);
  });
});

describe('approveWithAttestation', () => {
  it('approves on chain and signs the on-chain instruction hash', async () => {
    const pq = generateMlDsaKeypair();
    const sol = Keypair.generate().publicKey.toBase58();
    const provider = {
      instructionHash: vi.fn().mockResolvedValue(subject.instructionHash),
      approve: vi.fn().mockResolvedValue('approve-sig'),
      multisigAddress: () => subject.multisigAddress,
    } as unknown as MultisigProvider;

    const rec = await approveWithAttestation(provider, 7n, {
      solanaPubkey: sol,
      pqPublicKey: toHex(pq.publicKey),
      pqSecretKey: toHex(pq.secretKey),
    });
    expect(provider.approve).toHaveBeenCalledWith(7n);
    expect(rec.signature).toBe('approve-sig');
    expect(verifyApprovalAttestation(pq.publicKey, subject, fromHex(rec.pqSignature!))).toBe(true);
  });
});

describe('approveWithAttestation with an expected hash', () => {
  it('refuses to approve when the on-chain transaction differs from the one shown', async () => {
    const provider = {
      instructionHash: vi.fn().mockResolvedValue(subject.instructionHash),
      approve: vi.fn().mockResolvedValue('approve-sig'),
      multisigAddress: () => subject.multisigAddress,
    } as unknown as MultisigProvider;
    await expect(
      approveWithAttestation(provider, 7n, { solanaPubkey: 'x' }, '00'.repeat(32)),
    ).rejects.toThrow(/does not match/);
    expect(provider.approve).not.toHaveBeenCalled();
  });
});

describe('verifyOnChainApprovalQuorum', () => {
  const people = [0, 1, 2].map(() => ({
    sol: Keypair.generate().publicKey.toBase58(),
    pq: generateMlDsaKeypair(),
  }));
  const registry: Member[] = people.map((p, i) => ({
    solanaPubkey: p.sol,
    label: `m${i}`,
    pqPublicKey: toHex(p.pq.publicKey),
    joinedAt: 0,
  }));
  const records: ApprovalRecord[] = people.slice(0, 2).map((p) => ({
    memberPubkey: p.sol,
    signature: 'onchain-sig',
    signedAt: 0,
    pqSignature: toHex(signApprovalAttestation(p.pq.secretKey, subject)),
  }));
  const providerWith = (threshold: number) =>
    ({
      readConfig: vi.fn().mockResolvedValue({
        members: people.map((p) => p.sol),
        voters: people.map((p) => p.sol),
        threshold,
        transactionIndex: 7n,
      }),
      instructionHash: vi.fn().mockResolvedValue(subject.instructionHash),
      multisigAddress: () => subject.multisigAddress,
    }) as unknown as MultisigProvider;

  it('meets the quorum when the on-chain threshold is 2', async () => {
    const res = await verifyOnChainApprovalQuorum(providerWith(2), 7n, records, registry);
    expect(res.met).toBe(true);
  });

  it('takes the threshold from the chain: two attestations do not meet an on-chain 3', async () => {
    const res = await verifyOnChainApprovalQuorum(providerWith(3), 7n, records, registry);
    expect(res.attested).toHaveLength(2);
    expect(res.threshold).toBe(3);
    expect(res.met).toBe(false);
  });
});
