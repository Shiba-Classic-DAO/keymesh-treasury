import { useState } from 'react';
import { motion } from 'motion/react';
import { mockMintTreasuryWallet, type Member } from '@keymesh/sdk';
import { useSecureStorage } from '../hooks/useSecureStorage';
import { useTreasury } from '../hooks/useTreasury';
import type { MemberIdentity } from '../hooks/useMemberIdentity';

export function TreasurySetupScreen({
  identity,
  onComplete,
  onReset,
}: {
  identity: MemberIdentity;
  onComplete: () => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const { storage } = useSecureStorage();
  const { createTreasury, addMemberToTreasury } = useTreasury(storage);
  const [threshold, setThreshold] = useState(2);
  const [invitees, setInvitees] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!storage) {
      setError('Storage not initialized');
      return;
    }
    setError('');
    setIsCreating(true);

    try {
      const wallet = await mockMintTreasuryWallet();

      const founder: Member = {
        solanaPubkey: identity.solanaPubkey,
        label: identity.label,
        pqPublicKey: identity.pqPublicKey,
        joinedAt: identity.joinedAt,
      };

      await createTreasury(wallet, founder, Math.max(1, threshold));

      const pubkeys = invitees
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      for (const pubkey of pubkeys) {
        try {
          await addMemberToTreasury({
            solanaPubkey: pubkey,
            label: 'Member',
            joinedAt: Date.now(),
          });
        } catch (err) {
          // dedupe or invalid pubkey — skip for now
          console.warn('Skipping member:', pubkey, err);
        }
      }

      await onComplete();
    } catch (err) {
      setError(String(err));
    } finally {
      setIsCreating(false);
    }
  }

  async function handleReset() {
    try {
      await onReset();
    } catch (e) {
      console.error('Reset failed:', e);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950 px-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-lg rounded-xl border border-ink-700 bg-ink-900/60 p-8"
      >
        <h1 className="font-serif text-3xl italic text-ink-100">keymesh · treasury</h1>
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ink-500">
          Create your DAO treasury
        </p>

        <form onSubmit={handleSubmit} className="mt-8 space-y-5">
          <div>
            <label htmlFor="threshold" className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
              Approvals needed (threshold)
            </label>
            <input
              id="threshold"
              type="number"
              min={1}
              max={20}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
              required
            />
          </div>

          <div>
            <label htmlFor="invitees" className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
              Invite members (Solana pubkeys, comma or newline separated)
            </label>
            <textarea
              id="invitees"
              rows={4}
              value={invitees}
              onChange={(e) => setInvitees(e.target.value)}
              placeholder="Enter pubkeys..."
              className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
            />
          </div>

          <button
            type="submit"
            disabled={isCreating}
            className="w-full rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10 disabled:opacity-50"
          >
            {isCreating ? 'Creating Treasury…' : 'Create Treasury Wallet'}
          </button>
        </form>

        {error && (
          <p className="mt-4 font-mono text-[11px] text-accent-rust">{error}</p>
        )}

        <div className="mt-6 flex justify-between border-t border-ink-700 pt-4">
          <p className="font-mono text-[11px] text-ink-400">
            Founder: {identity.solanaPubkey.slice(0, 16)}…
          </p>
          <button
            onClick={handleReset}
            className="font-mono text-[10px] uppercase tracking-widest text-accent-rust transition hover:underline"
          >
            Reset Identity
          </button>
        </div>
      </motion.div>
    </div>
  );
}
