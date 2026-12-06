import { describe, it, expect } from 'vitest';
import { Keypair } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';
import {
  applyKeyCard,
  createKeyCard,
  keySlotFills,
  verifyKeyCard,
  type MemberKeyCard,
} from './member-keys';
import { createEncryptedBlob, verifyRemoteState } from './state-sync';
import {
  fromHex,
  generateMlDsaKeypair,
  generateMlKemKeypair,
  toHex,
  type MlDsaKeypair,
} from './pq-crypto';
import type { Member, TreasuryState } from './treasury';
import { makeWalletDescriptor } from './__fixtures__/wallet';

interface Invitee {
  wallet: Keypair;
  pq: MlDsaKeypair;
  kemPublicKey: Uint8Array;
}

function makeInvitee(): Invitee {
  return {
    wallet: Keypair.generate(),
    pq: generateMlDsaKeypair(),
    kemPublicKey: generateMlKemKeypair().publicKey,
  };
}

/** A Solana Keypair's secretKey is seed||pubkey; Ed25519 signs with the seed. */
const walletSigner = (kp: Keypair) => async (msg: Uint8Array) =>
  ed25519.sign(msg, kp.secretKey.slice(0, 32));

function cardFor(i: Invitee, signer = i.wallet): Promise<MemberKeyCard> {
  return createKeyCard({
    solanaPubkey: i.wallet.publicKey.toBase58(),
    pqPublicKey: i.pq.publicKey,
    pqSecretKey: i.pq.secretKey,
    kemPublicKey: i.kemPublicKey,
    issuedAt: 5_000,
    signWithWallet: walletSigner(signer),
  });
}

const alicePq = generateMlDsaKeypair();
const alice: Member = {
  solanaPubkey: Keypair.generate().publicKey.toBase58(),
  label: 'Alice',
  pqPublicKey: toHex(alicePq.publicKey),
  kemPublicKey: toHex(generateMlKemKeypair().publicKey),
  joinedAt: 1,
};
const syncKey = toHex(crypto.getRandomValues(new Uint8Array(32)));

function stateWith(invitee: Invitee): TreasuryState {
  return {
    wallet: makeWalletDescriptor(),
    members: [
      alice,
      { solanaPubkey: invitee.wallet.publicKey.toBase58(), label: 'Dana', joinedAt: 2 },
    ],
    threshold: 2,
    epoch: 1,
    proposals: {},
    updatedAt: 1_000,
    syncKey,
  };
}

describe('key cards', () => {
  it('verifies a card signed by the wallet and the ML-DSA key', async () => {
    expect(verifyKeyCard(await cardFor(makeInvitee()))).toBe(true);
  });

  it('rejects a card whose wallet signature comes from another wallet', async () => {
    const i = makeInvitee();
    expect(verifyKeyCard(await cardFor(i, Keypair.generate()))).toBe(false);
  });

  it('rejects a card whose ML-DSA key was swapped after signing', async () => {
    const card = await cardFor(makeInvitee());
    const other = toHex(generateMlDsaKeypair().publicKey);
    expect(verifyKeyCard({ ...card, pqPublicKey: other })).toBe(false);
  });

  it('rejects a card whose ML-KEM key was swapped after signing', async () => {
    const card = await cardFor(makeInvitee());
    expect(verifyKeyCard({ ...card, kemPublicKey: toHex(generateMlKemKeypair().publicKey) })).toBe(
      false,
    );
  });

  it('rejects garbage without throwing', () => {
    expect(verifyKeyCard(null)).toBe(false);
    expect(verifyKeyCard({ v: 1 })).toBe(false);
  });
});

describe('applyKeyCard', () => {
  it('fills the empty slots of the named member', async () => {
    const i = makeInvitee();
    const base = stateWith(i);
    const next = applyKeyCard(base, await cardFor(i));
    const dana = next.members[1];
    expect(dana.pqPublicKey).toBe(toHex(i.pq.publicKey));
    expect(dana.kemPublicKey).toBe(toHex(i.kemPublicKey));
    expect(keySlotFills(next, base)).toEqual([i.wallet.publicKey.toBase58()]);
  });

  it('refuses to replace a key that is already set', async () => {
    const i = makeInvitee();
    const filled = applyKeyCard(stateWith(i), await cardFor(i));
    const again = { ...makeInvitee(), wallet: i.wallet };
    await expect(async () => applyKeyCard(filled, await cardFor(again))).rejects.toThrow(
      /already has keys/,
    );
  });

  it('refuses a card for a wallet that is not a member', async () => {
    const i = makeInvitee();
    const stranger = makeInvitee();
    await expect(async () => applyKeyCard(stateWith(i), await cardFor(stranger))).rejects.toThrow(
      /no member/,
    );
  });
});

describe('verifyRemoteState with a key slot fill', () => {
  it('adopts a fill that a trusted member applied and published, without M-of-N', async () => {
    const i = makeInvitee();
    const trusted = stateWith(i);
    const remote = { ...applyKeyCard(trusted, await cardFor(i)), updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, alicePq.secretKey, alicePq.publicKey);
    const adopted = await verifyRemoteState(blob, fromHex(syncKey), trusted);
    expect(adopted.members[1].pqPublicKey).toBe(toHex(i.pq.publicKey));
  });

  it('rejects a fill that also lowers the threshold', async () => {
    const i = makeInvitee();
    const trusted = stateWith(i);
    const remote = {
      ...applyKeyCard(trusted, await cardFor(i)),
      threshold: 1,
      updatedAt: 2_000,
    };
    const blob = await createEncryptedBlob(remote, alicePq.secretKey, alicePq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /0 of 2 required/,
    );
  });

  it('rejects a key replacement dressed up as a fill, even from a trusted member', async () => {
    const i = makeInvitee();
    const trusted = applyKeyCard(stateWith(i), await cardFor(i));
    const thief = { ...makeInvitee(), wallet: i.wallet };
    const card = await cardFor(thief);
    const members = trusted.members.map((m, k) =>
      k === 1 ? { ...m, pqPublicKey: card.pqPublicKey, kemPublicKey: card.kemPublicKey } : m,
    );
    const remote = {
      ...trusted,
      members,
      keyCards: { [card.solanaPubkey]: card },
      updatedAt: 2_000,
    };
    const blob = await createEncryptedBlob(remote, alicePq.secretKey, alicePq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /0 of 2 required/,
    );
  });

  it('rejects a fill without a card', async () => {
    const i = makeInvitee();
    const trusted = stateWith(i);
    const filled = applyKeyCard(trusted, await cardFor(i));
    const remote = { ...filled, keyCards: {}, updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, alicePq.secretKey, alicePq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /0 of 2 required/,
    );
  });

  it('rejects a fill the invitee signs itself: it is not yet a trusted signer', async () => {
    const i = makeInvitee();
    const trusted = stateWith(i);
    const remote = { ...applyKeyCard(trusted, await cardFor(i)), updatedAt: 2_000 };
    const blob = await createEncryptedBlob(remote, i.pq.secretKey, i.pq.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /not a trusted member/,
    );
  });

  it('rejects a fill signed by a stranger who is not the filled member', async () => {
    const i = makeInvitee();
    const trusted = stateWith(i);
    const remote = { ...applyKeyCard(trusted, await cardFor(i)), updatedAt: 2_000 };
    const mallory = generateMlDsaKeypair();
    const blob = await createEncryptedBlob(remote, mallory.secretKey, mallory.publicKey);
    await expect(verifyRemoteState(blob, fromHex(syncKey), trusted)).rejects.toThrow(
      /not a trusted member/,
    );
  });
});
