import { useState } from 'react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { useWallet } from '@solana/wallet-adapter-react';
import { motion, AnimatePresence } from 'motion/react';
import { useMemberIdentity } from '../hooks/useMemberIdentity';
import { useSecureStorage } from '../hooks/useSecureStorage';

export function OnboardingScreen({
  onComplete,
  onRestore,
}: {
  onComplete: () => void;
  onRestore: () => void;
}) {
  const { storage, isReady, init, unlock, hasVault } = useSecureStorage();
  const { identity, createIdentity } = useMemberIdentity(storage);
  const wallet = useWallet();
  const [passphrase, setPassphrase] = useState('');
  const [step, setStep] = useState(1);
  const [error, setError] = useState('');

  async function handlePassphraseSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!passphrase.trim()) return;
    setError('');
    try {
      if (hasVault) {
        await unlock(passphrase.trim());
      } else {
        await init(passphrase.trim());
      }
      setStep(2);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleConnectWallet() {
    if (!wallet.publicKey || !storage) return;
    setError('');
    try {
      await createIdentity(wallet.publicKey.toBase58(), 'Me');
      setStep(3);
    } catch (err) {
      setError(String(err));
    }
  }

  if (identity) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950 px-4">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md rounded-xl border border-ink-700 bg-ink-900/60 p-8 text-center"
        >
          <h2 className="font-serif text-2xl italic text-accent-lime">Identity ready</h2>
          <p className="mt-2 font-mono text-[11px] text-ink-400">
            Solana: {identity.solanaPubkey.slice(0, 16)}…
          </p>
          <button
            onClick={onComplete}
            className="mt-6 rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10"
          >
            Continue
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950 px-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md rounded-xl border border-ink-700 bg-ink-900/60 p-8"
      >
        <h1 className="font-serif text-3xl italic text-ink-100">keymesh · treasury</h1>
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ink-500">
          Secure DAO treasury for Solana
        </p>

        <AnimatePresence mode="wait">
          {step === 1 && (
            <motion.form
              key="step1"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              onSubmit={handlePassphraseSubmit}
              className="mt-8 space-y-4"
            >
              <label
                htmlFor="passphrase"
                className="block font-mono text-[10px] uppercase tracking-widest text-ink-400"
              >
                {hasVault ? 'Unlock your vault' : 'Set your vault passphrase'}
              </label>
              <input
                id="passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                className="w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                placeholder={hasVault ? 'enter passphrase' : 'minimum 12 characters'}
                minLength={hasVault ? 1 : 12}
                required
              />
              <button
                type="submit"
                className="w-full rounded-md border border-accent-violet/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-violet transition hover:bg-accent-violet/10"
              >
                {hasVault ? 'Unlock Secure Storage' : 'Initialize Secure Storage'}
              </button>
              {hasVault && (
                <button
                  type="button"
                  onClick={onRestore}
                  className="mt-3 w-full rounded-md border border-ink-600 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-ink-400 transition hover:bg-ink-800"
                >
                  Restore from Backup
                </button>
              )}
            </motion.form>
          )}

          {step === 2 && (
            <motion.div
              key="step2"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="mt-8 space-y-4"
            >
              <p className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
                Connect your Solana wallet
              </p>
              <div className="flex justify-center py-4">
                <WalletMultiButton />
              </div>
              {wallet.publicKey && (
                <button
                  onClick={handleConnectWallet}
                  className="w-full rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10"
                >
                  Generate ML-DSA Keypair &amp; Continue
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {error && <p className="mt-4 font-mono text-[11px] text-accent-rust">{error}</p>}
      </motion.div>
    </div>
  );
}
