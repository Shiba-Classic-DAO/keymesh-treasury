/**
 * Member key cards: how a member who was added by Solana address alone
 * brings in their post-quantum keys.
 *
 * A member is added to the treasury by the M-of-N config rule in
 * `state-sync.ts`. An invitee often has no ML-DSA or ML-KEM key at that point:
 * the other members only know the wallet address. Once the invitee opens the
 * app, it generates both keys and publishes a key card:
 *
 *   - `walletSignature`: Ed25519 signature of the member's Solana key over the
 *     card message. It binds the keys to the address the members approved.
 *   - `pqProof`: ML-DSA-65 signature with the new ML-DSA key over the same
 *     message (proof of possession, so nobody can claim someone else's key).
 *
 * The ML-KEM key has no proof of possession: a KEM key cannot sign. A wrong
 * KEM key only hurts its owner, who then cannot open the sync key sealed to
 * it (see `state-sync.ts`, key wraps). It does not let anyone else read.
 *
 * Delivery: the invitee has no syncKey yet and cannot publish a state. It
 * hands the card to an existing member (text or QR), who applies it and
 * publishes the state with their own ML-DSA key.
 *
 * Slot-fill rule (`keySlotFills`): a key card may only fill an EMPTY slot. A
 * member whose ML-DSA key is already set changes it through the M-of-N config
 * rule, never through a card. Otherwise a stolen wallet key alone would be
 * enough to replace a member's PQ identity.
 *
 * Accepted trade-off: the FIRST valid card for an empty slot wins. Whoever
 * holds the wallet key of a member without PQ keys can occupy that slot. The
 * members undo it only through the M-of-N config rule.
 */

import { ed25519 } from '@noble/curves/ed25519';
import bs58 from 'bs58';
import { fromHex, mlDsaSign, mlDsaVerify, toHex } from './pq-crypto';
import type { Member, TreasuryState } from './treasury';

export const KEY_CARD_VERSION = 1;
const KEY_CARD_DOMAIN = 'keymesh/member-keys/v1';

export interface MemberKeyCard {
  v: number; // KEY_CARD_VERSION
  solanaPubkey: string; // base58
  pqPublicKey: string; // hex, ML-DSA-65
  kemPublicKey: string; // hex, ML-KEM-768
  issuedAt: number; // epoch ms
  walletSignature: string; // base58, Ed25519 by solanaPubkey
  pqProof: string; // hex, ML-DSA-65 by pqPublicKey
}

/** The exact bytes a wallet and the ML-DSA key sign for a card. */
export function keyCardMessage(card: {
  solanaPubkey: string;
  pqPublicKey: string;
  kemPublicKey: string;
  issuedAt: number;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      KEY_CARD_DOMAIN,
      card.solanaPubkey,
      card.pqPublicKey.toLowerCase(),
      card.kemPublicKey.toLowerCase(),
      String(card.issuedAt),
    ].join('\n'),
  );
}

/**
 * Build a key card. `signWithWallet` is the wallet's message signing (for a
 * browser wallet: `signMessage`); it must return the raw 64-byte Ed25519
 * signature.
 */
export async function createKeyCard(opts: {
  solanaPubkey: string;
  pqPublicKey: Uint8Array;
  pqSecretKey: Uint8Array;
  kemPublicKey: Uint8Array;
  issuedAt?: number;
  signWithWallet: (message: Uint8Array) => Promise<Uint8Array>;
}): Promise<MemberKeyCard> {
  const body = {
    solanaPubkey: opts.solanaPubkey,
    pqPublicKey: toHex(opts.pqPublicKey),
    kemPublicKey: toHex(opts.kemPublicKey),
    issuedAt: opts.issuedAt ?? Date.now(),
  };
  const msg = keyCardMessage(body);
  const walletSig = await opts.signWithWallet(msg);
  if (walletSig.length !== 64) throw new Error('wallet signature must be 64 bytes');
  return {
    v: KEY_CARD_VERSION,
    ...body,
    walletSignature: bs58.encode(walletSig),
    pqProof: toHex(mlDsaSign(opts.pqSecretKey, msg)),
  };
}

/** True if both signatures of the card verify. Never throws. */
export function verifyKeyCard(card: unknown): card is MemberKeyCard {
  if (typeof card !== 'object' || card === null) return false;
  const c = card as Record<string, unknown>;
  if (c.v !== KEY_CARD_VERSION) return false;
  for (const k of ['solanaPubkey', 'pqPublicKey', 'kemPublicKey', 'walletSignature', 'pqProof']) {
    if (typeof c[k] !== 'string') return false;
  }
  if (typeof c.issuedAt !== 'number' || !Number.isFinite(c.issuedAt)) return false;
  try {
    const kc = c as unknown as MemberKeyCard;
    const msg = keyCardMessage(kc);
    const walletKey = bs58.decode(kc.solanaPubkey);
    if (walletKey.length !== 32) return false;
    if (!ed25519.verify(bs58.decode(kc.walletSignature), msg, walletKey)) return false;
    return mlDsaVerify(fromHex(kc.pqPublicKey), msg, fromHex(kc.pqProof));
  } catch {
    return false;
  }
}

/**
 * Put the keys of a verified card into the member's empty slots. Throws if
 * the card does not verify, names no member, or would replace a key.
 */
export function applyKeyCard(state: TreasuryState, card: MemberKeyCard): TreasuryState {
  if (!verifyKeyCard(card)) throw new Error('key card does not verify');
  const idx = state.members.findIndex((m) => m.solanaPubkey === card.solanaPubkey);
  if (idx === -1) throw new Error('key card names no member of this treasury');
  const m = state.members[idx];
  if (m.pqPublicKey || m.kemPublicKey) {
    throw new Error('member already has keys; a key change needs the M-of-N config rule');
  }
  const pq = card.pqPublicKey.toLowerCase();
  if (state.members.some((o) => o.pqPublicKey?.toLowerCase() === pq)) {
    throw new Error('ML-DSA key already belongs to another member');
  }
  const members: Member[] = [...state.members];
  members[idx] = { ...m, pqPublicKey: pq, kemPublicKey: card.kemPublicKey.toLowerCase() };
  return {
    ...state,
    members,
    keyCards: { ...(state.keyCards ?? {}), [card.solanaPubkey]: card },
    updatedAt: Date.now(),
  };
}

/**
 * Decide whether `candidate` differs from `trusted` in its configuration ONLY
 * by filling empty key slots, each backed by a valid card in
 * `candidate.keyCards`. Returns the Solana keys of the filled members, or null
 * if anything else in the configuration changed.
 */
export function keySlotFills(candidate: TreasuryState, trusted: TreasuryState): string[] | null {
  if (candidate.threshold !== trusted.threshold) return null;
  if (candidate.syncKey !== trusted.syncKey) return null;
  if (JSON.stringify(sortKeys(candidate.wallet)) !== JSON.stringify(sortKeys(trusted.wallet))) {
    return null;
  }
  if (candidate.members.length !== trusted.members.length) return null;
  const before = new Map(trusted.members.map((m) => [m.solanaPubkey, m]));
  const filled: string[] = [];
  for (const m of candidate.members) {
    const t = before.get(m.solanaPubkey);
    if (!t || t.label !== m.label) return null;
    const samePq = (t.pqPublicKey ?? '') === (m.pqPublicKey ?? '');
    const sameKem = (t.kemPublicKey ?? '') === (m.kemPublicKey ?? '');
    if (samePq && sameKem) continue;
    // Only an empty slot may change, and only both keys together, as the card has them.
    if (t.pqPublicKey || t.kemPublicKey) return null;
    const card = candidate.keyCards?.[m.solanaPubkey];
    if (!card || !verifyKeyCard(card) || card.solanaPubkey !== m.solanaPubkey) return null;
    if (card.pqPublicKey.toLowerCase() !== (m.pqPublicKey ?? '').toLowerCase()) return null;
    if (card.kemPublicKey.toLowerCase() !== (m.kemPublicKey ?? '').toLowerCase()) return null;
    filled.push(m.solanaPubkey);
  }
  const pqKeys = candidate.members.map((m) => m.pqPublicKey?.toLowerCase()).filter(Boolean);
  if (new Set(pqKeys).size !== pqKeys.length) return null;
  return filled;
}

function sortKeys(o: object): Record<string, unknown> {
  const src = o as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(src)
      .sort()
      .map((k) => [k, src[k]]),
  );
}
