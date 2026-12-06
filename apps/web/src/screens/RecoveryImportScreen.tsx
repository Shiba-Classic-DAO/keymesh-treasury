import { useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  combineRecoveryShares,
  decryptRecoveryShare,
  shareFromQrString,
  shareFromFileBlob,
  type RecoveryShareEnvelope,
} from '@keymesh/sdk';
import type { MemberIdentity } from '../hooks/useMemberIdentity';

interface RecoveryImportScreenProps {
  onRestore: (identity: MemberIdentity) => Promise<void>;
  onCancel: () => void;
}

type ImportMethod = 'file' | 'qr' | 'text';

export function RecoveryImportScreen({ onRestore, onCancel }: RecoveryImportScreenProps) {
  const [method, setMethod] = useState<ImportMethod>('file');
  const [shares, setShares] = useState<
    { envelope: RecoveryShareEnvelope; decrypted: Uint8Array }[]
  >([]);
  const [qrText, setQrText] = useState('');
  const [textInput, setTextInput] = useState('');
  const [error, setError] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  // Derive ML-KEM secret key from a passphrase (same POC placeholder as secure-storage)
  const deriveKemSecret = useCallback(async (passphrase: string): Promise<Uint8Array> => {
    const enc = new TextEncoder().encode(passphrase);
    const salt = new Uint8Array(16); // zero salt for this demo — production uses Argon2id
    let acc = enc;
    for (let i = 0; i < 100_000; i++) {
      acc = new Uint8Array(
        await crypto.subtle.digest('SHA-256', concatBytes(acc, salt) as BufferSource),
      );
    }
    return acc;
  }, []);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    try {
      const envelope = await shareFromFileBlob(file);
      // For the import flow, the user must provide their recovery passphrase
      // In this demo we derive the ML-KEM secret from a prompt
      const passphrase = window.prompt('Enter recovery passphrase for this share:');
      if (!passphrase) return;
      const secretKey = await deriveKemSecret(passphrase);
      const decrypted = await decryptRecoveryShare(envelope, secretKey);
      setShares((prev) => [...prev, { envelope, decrypted }]);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
      e.target.value = ''; // reset input
    }
  }

  async function handleQrSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!qrText.trim()) return;
    setIsBusy(true);
    try {
      const envelope = shareFromQrString(qrText.trim());
      const passphrase = window.prompt('Enter recovery passphrase for this share:');
      if (!passphrase) return;
      const secretKey = await deriveKemSecret(passphrase);
      const decrypted = await decryptRecoveryShare(envelope, secretKey);
      setShares((prev) => [...prev, { envelope, decrypted }]);
      setQrText('');
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleTextSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!textInput.trim()) return;
    setIsBusy(true);
    try {
      const envelope = shareFromQrString(textInput.trim());
      const passphrase = window.prompt('Enter recovery passphrase for this share:');
      if (!passphrase) return;
      const secretKey = await deriveKemSecret(passphrase);
      const decrypted = await decryptRecoveryShare(envelope, secretKey);
      setShares((prev) => [...prev, { envelope, decrypted }]);
      setTextInput('');
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRestore() {
    setError('');
    setIsBusy(true);
    try {
      if (shares.length < 2) throw new Error('at least 2 shares required');
      // Verify all shares match the same parameters
      const first = shares[0].envelope;
      if (!shares.every((s) => s.envelope.totalShares === first.totalShares)) {
        throw new Error('shares have mismatched totalShares');
      }
      if (!shares.every((s) => s.envelope.threshold === first.threshold)) {
        throw new Error('shares have mismatched threshold');
      }
      if (shares.length < first.threshold) {
        throw new Error(`need at least ${first.threshold} shares to reconstruct`);
      }

      const decryptedShares = shares.map((s) => s.decrypted);
      const reconstructed = combineRecoveryShares(decryptedShares);
      const pqSecretKeyHex = new TextDecoder().decode(reconstructed);

      // Validate it's a hex string of reasonable length (ML-DSA-65 secret is 4032 bytes = 8064 hex chars)
      if (!/^[0-9a-fA-F]+$/.test(pqSecretKeyHex) || pqSecretKeyHex.length < 64) {
        throw new Error('reconstructed secret does not look like a valid identity key');
      }

      // Prompt for Solana pubkey and label
      const solanaPubkey = window.prompt('Enter your Solana public key (base58):');
      if (!solanaPubkey) return;
      const label = window.prompt('Enter identity label:') || 'Restored Identity';

      // Derive PQ public key from secret key
      // For demo purposes we accept the pubkey as provided
      const identity: MemberIdentity = {
        solanaPubkey: solanaPubkey.trim(),
        label,
        pqPublicKey: '', // In production we would derive this from the secret key
        pqSecretKey: pqSecretKeyHex,
        joinedAt: Date.now(),
      };

      await onRestore(identity);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  const threshold = shares[0]?.envelope.threshold ?? 0;
  const totalShares = shares[0]?.envelope.totalShares ?? 0;
  const canRestore = shares.length >= threshold && threshold >= 2;

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950 px-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-lg rounded-xl border border-ink-700 bg-ink-900/60 p-8"
      >
        <h1 className="font-serif text-2xl italic text-ink-100">Restore Identity</h1>
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ink-500">
          Import recovery shares from backup
        </p>

        <div className="mt-8 flex gap-2">
          {(['file', 'qr', 'text'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMethod(m)}
              className={`rounded-md border px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest transition ${
                method === m
                  ? 'border-accent-violet bg-accent-violet/10 text-accent-violet'
                  : 'border-ink-700 bg-ink-900 text-ink-400 hover:border-ink-600'
              }`}
            >
              {m === 'file' ? 'Upload File' : m === 'qr' ? 'QR / Hex' : 'Paste Text'}
            </button>
          ))}
        </div>

        <AnimatePresence mode="wait">
          {method === 'file' && (
            <motion.div
              key="file"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              className="mt-6"
            >
              <label className="block cursor-pointer rounded-md border border-dashed border-ink-600 bg-ink-950 p-8 text-center transition hover:border-accent-violet">
                <span className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
                  Drop a recovery JSON file or click to browse
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </motion.div>
          )}

          {method === 'qr' && (
            <motion.form
              key="qr"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              onSubmit={handleQrSubmit}
              className="mt-6 space-y-3"
            >
              <textarea
                value={qrText}
                onChange={(e) => setQrText(e.target.value)}
                placeholder="Paste hex-encoded recovery share…"
                className="h-24 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-[10px] text-ink-100 outline-none focus:border-accent-violet"
              />
              <button
                type="submit"
                disabled={isBusy || !qrText.trim()}
                className="w-full rounded-md border border-accent-cyan/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-cyan transition hover:bg-accent-cyan/10 disabled:opacity-50"
              >
                {isBusy ? 'Decrypting…' : 'Import Share'}
              </button>
            </motion.form>
          )}

          {method === 'text' && (
            <motion.form
              key="text"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              onSubmit={handleTextSubmit}
              className="mt-6 space-y-3"
            >
              <textarea
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Paste printable recovery string…"
                className="h-24 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-[10px] text-ink-100 outline-none focus:border-accent-violet"
              />
              <button
                type="submit"
                disabled={isBusy || !textInput.trim()}
                className="w-full rounded-md border border-accent-cyan/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-cyan transition hover:bg-accent-cyan/10 disabled:opacity-50"
              >
                {isBusy ? 'Decrypting…' : 'Import Share'}
              </button>
            </motion.form>
          )}
        </AnimatePresence>

        {shares.length > 0 && (
          <div className="mt-6 rounded-xl border border-ink-700 bg-ink-900/40 p-4">
            <h3 className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
              Imported Shares
            </h3>
            <div className="mt-3 space-y-2">
              {shares.map((s, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-md border border-ink-800 bg-ink-950/50 px-3 py-2"
                >
                  <span className="font-mono text-[11px] text-ink-300">
                    Share {s.envelope.shareIndex} of {s.envelope.totalShares}
                  </span>
                  <span className="font-mono text-[10px] text-accent-cyan">
                    {s.envelope.contactLabel}
                  </span>
                </div>
              ))}
            </div>
            {threshold > 0 && (
              <p className="mt-2 font-mono text-[10px] text-ink-500">
                {shares.length} of {threshold} required shares imported
                {canRestore && ' — ready to restore'}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 flex gap-3">
          <button
            onClick={handleRestore}
            disabled={isBusy || !canRestore}
            className="flex-1 rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10 disabled:opacity-50"
          >
            {isBusy ? 'Restoring…' : 'Restore Identity'}
          </button>
          <button
            onClick={onCancel}
            className="rounded-md border border-ink-600 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-ink-300 transition hover:bg-ink-800"
          >
            Cancel
          </button>
        </div>

        {error && (
          <p className="mt-4 rounded-md border border-accent-rust/30 bg-accent-rust/10 p-3 font-mono text-[11px] text-accent-rust">
            {error}
          </p>
        )}
      </motion.div>
    </div>
  );
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
