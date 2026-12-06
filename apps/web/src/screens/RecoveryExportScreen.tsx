import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  generateRecoveryShares,
  encryptRecoveryShare,
  shareToQrString,
  shareToFileBlob,
  generateMlKemKeypair,
  type RecoveryShareEnvelope,
} from '@keymesh/sdk';
import type { MemberIdentity } from '../hooks/useMemberIdentity';

interface RecoveryExportScreenProps {
  identity: MemberIdentity;
  onDone: () => void;
}

export function RecoveryExportScreen({ identity, onDone }: RecoveryExportScreenProps) {
  const [totalShares, setTotalShares] = useState(3);
  const [threshold, setThreshold] = useState(2);
  const [contacts, setContacts] = useState<{ label: string; kemPubkey: string }[]>([
    { label: 'Recovery Contact 1', kemPubkey: '' },
    { label: 'Recovery Contact 2', kemPubkey: '' },
  ]);
  const [generated, setGenerated] = useState<RecoveryShareEnvelope[] | null>(null);
  const [exportMode, setExportMode] = useState<'file' | 'qr' | 'print'>('file');
  const [selectedShare, setSelectedShare] = useState(0);
  const [error, setError] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  function updateContact(index: number, field: 'label' | 'kemPubkey', value: string) {
    setContacts((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }

  function addContact() {
    setContacts((prev) => [
      ...prev,
      { label: `Recovery Contact ${prev.length + 1}`, kemPubkey: '' },
    ]);
  }

  function removeContact(index: number) {
    setContacts((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleGenerate() {
    setError('');
    setIsBusy(true);
    try {
      if (!identity.pqSecretKey) throw new Error('Identity has no PQ secret key');
      const secret = new TextEncoder().encode(identity.pqSecretKey);
      const shares = generateRecoveryShares(secret, totalShares, threshold);

      const envelopes: RecoveryShareEnvelope[] = [];
      for (let i = 0; i < totalShares; i++) {
        const contact = contacts[i] ?? { label: `Share ${i + 1}`, kemPubkey: '' };
        let recipientPubkey: Uint8Array;
        if (contact.kemPubkey.trim()) {
          recipientPubkey = hexToU8(contact.kemPubkey.trim());
        } else {
          // If no pubkey provided, generate a fresh one for this contact
          const kp = generateMlKemKeypair();
          recipientPubkey = kp.publicKey;
        }
        const envelope = await encryptRecoveryShare(
          shares[i],
          i + 1,
          totalShares,
          threshold,
          recipientPubkey,
          contact.label,
        );
        envelopes.push(envelope);
      }
      setGenerated(envelopes);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  function handleDownload(envelope: RecoveryShareEnvelope) {
    const blob = shareToFileBlob(envelope);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `keymesh-recovery-share-${envelope.shareIndex}-of-${envelope.totalShares}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const selectedEnvelope = generated?.[selectedShare];

  return (
    <div className="min-h-screen bg-ink-950 px-4 py-10">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="mx-auto max-w-2xl"
      >
        <header className="mb-8 flex items-center justify-between border-b border-ink-700 pb-6">
          <div>
            <h1 className="font-serif text-2xl italic text-ink-100">Backup &amp; Recovery</h1>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.3em] text-ink-500">
              Export encrypted recovery shares
            </p>
          </div>
          <button
            onClick={onDone}
            className="rounded-md border border-ink-600 bg-ink-900 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-ink-300 transition hover:bg-ink-800"
          >
            Back to Dashboard
          </button>
        </header>

        {!generated && (
          <section className="space-y-6">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
                <label className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
                  Total Shares (N)
                </label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={totalShares}
                  onChange={(e) =>
                    setTotalShares(Math.max(2, Math.min(10, Number(e.target.value))))
                  }
                  className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                />
              </div>
              <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
                <label className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
                  Threshold (M)
                </label>
                <input
                  type="number"
                  min={2}
                  max={totalShares}
                  value={threshold}
                  onChange={(e) =>
                    setThreshold(Math.max(2, Math.min(totalShares, Number(e.target.value))))
                  }
                  className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                />
              </div>
            </div>

            <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
                  Recovery Contacts
                </h3>
                <button
                  onClick={addContact}
                  disabled={contacts.length >= totalShares}
                  className="rounded-md border border-accent-cyan/30 bg-ink-900 px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-accent-cyan transition hover:bg-accent-cyan/10 disabled:opacity-30"
                >
                  Add Contact
                </button>
              </div>
              <div className="mt-4 space-y-3">
                {contacts.map((c, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <input
                      type="text"
                      value={c.label}
                      onChange={(e) => updateContact(i, 'label', e.target.value)}
                      placeholder="Label"
                      className="flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                    />
                    <input
                      type="text"
                      value={c.kemPubkey}
                      onChange={(e) => updateContact(i, 'kemPubkey', e.target.value)}
                      placeholder="ML-KEM pubkey (hex) — optional"
                      className="flex-[2] rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                    />
                    <button
                      onClick={() => removeContact(i)}
                      className="rounded-md border border-accent-rust/30 bg-ink-900 px-2 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-rust transition hover:bg-accent-rust/10"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              <p className="mt-3 font-mono text-[10px] text-ink-500">
                If no ML-KEM pubkey is provided, a fresh keypair is generated for that contact. In
                production you would paste the contact&apos;s pubkey here.
              </p>
            </div>

            <button
              onClick={handleGenerate}
              disabled={isBusy || contacts.length < threshold}
              className="w-full rounded-md border border-accent-violet/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-violet transition hover:bg-accent-violet/10 disabled:opacity-50"
            >
              {isBusy
                ? 'Generating…'
                : `Generate ${totalShares} Encrypted Shares (${threshold} of ${totalShares})`}
            </button>
            {contacts.length < threshold && (
              <p className="font-mono text-[10px] text-accent-amber">
                You need at least {threshold} recovery contacts.
              </p>
            )}
          </section>
        )}

        <AnimatePresence>
          {generated && (
            <motion.section
              key="generated"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              className="mt-6 space-y-6"
            >
              <div className="rounded-xl border border-accent-lime/20 bg-accent-lime/5 p-4">
                <p className="font-mono text-[11px] text-accent-lime">
                  {generated.length} recovery shares generated. Any {threshold} of {totalShares}{' '}
                  shares can reconstruct your identity.
                </p>
              </div>

              <div className="flex gap-2">
                {generated.map((env, i) => (
                  <button
                    key={i}
                    onClick={() => setSelectedShare(i)}
                    className={`rounded-md border px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest transition ${
                      selectedShare === i
                        ? 'border-accent-violet bg-accent-violet/10 text-accent-violet'
                        : 'border-ink-700 bg-ink-900 text-ink-400 hover:border-ink-600'
                    }`}
                  >
                    Share {i + 1}
                  </button>
                ))}
              </div>

              {selectedEnvelope && (
                <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
                      Share {selectedEnvelope.shareIndex} of {selectedEnvelope.totalShares}
                    </h3>
                    <span className="font-mono text-[10px] text-ink-500">
                      {selectedEnvelope.contactLabel}
                    </span>
                  </div>
                  <p className="mt-2 font-mono text-[10px] text-ink-500">
                    Checksum: {selectedEnvelope.checksum}
                  </p>

                  <div className="mt-4 flex gap-2">
                    {(['file', 'qr', 'print'] as const).map((mode) => (
                      <button
                        key={mode}
                        onClick={() => setExportMode(mode)}
                        className={`rounded-md border px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest transition ${
                          exportMode === mode
                            ? 'border-accent-cyan bg-accent-cyan/10 text-accent-cyan'
                            : 'border-ink-700 bg-ink-900 text-ink-400 hover:border-ink-600'
                        }`}
                      >
                        {mode === 'file' ? 'File' : mode === 'qr' ? 'QR String' : 'Printable'}
                      </button>
                    ))}
                  </div>

                  <div className="mt-4">
                    {exportMode === 'file' && (
                      <button
                        onClick={() => handleDownload(selectedEnvelope)}
                        className="rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10"
                      >
                        Download JSON
                      </button>
                    )}
                    {exportMode === 'qr' && (
                      <div className="space-y-2">
                        <textarea
                          readOnly
                          value={shareToQrString(selectedEnvelope)}
                          className="h-32 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-[10px] text-ink-300"
                        />
                        <button
                          onClick={() =>
                            navigator.clipboard.writeText(shareToQrString(selectedEnvelope))
                          }
                          className="rounded-md border border-ink-600 bg-ink-900 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-ink-300 transition hover:bg-ink-800"
                        >
                          Copy to Clipboard
                        </button>
                      </div>
                    )}
                    {exportMode === 'print' && (
                      <div className="space-y-2">
                        <div className="rounded-md border border-dashed border-ink-600 bg-ink-950 p-6 text-center">
                          <p className="font-mono text-[10px] uppercase tracking-widest text-ink-500">
                            Recovery Share {selectedEnvelope.shareIndex} of{' '}
                            {selectedEnvelope.totalShares}
                          </p>
                          <p className="mt-2 font-mono text-sm text-ink-100">
                            {selectedEnvelope.checksum}
                          </p>
                          <p className="mt-1 font-mono text-[10px] text-ink-500">
                            Threshold: {selectedEnvelope.threshold} of{' '}
                            {selectedEnvelope.totalShares}
                          </p>
                          <p className="mt-1 font-mono text-[9px] text-ink-600">
                            Created {new Date(selectedEnvelope.createdAt).toLocaleString()}
                          </p>
                        </div>
                        <button
                          onClick={() => window.print()}
                          className="rounded-md border border-ink-600 bg-ink-900 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-ink-300 transition hover:bg-ink-800"
                        >
                          Print
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <button
                onClick={() => setGenerated(null)}
                className="w-full rounded-md border border-ink-600 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-ink-300 transition hover:bg-ink-800"
              >
                Regenerate Shares
              </button>
            </motion.section>
          )}
        </AnimatePresence>

        {error && (
          <p className="mt-6 rounded-md border border-accent-rust/30 bg-accent-rust/10 p-3 font-mono text-[11px] text-accent-rust">
            {error}
          </p>
        )}
      </motion.div>
    </div>
  );
}

function hexToU8(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('invalid hex length');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}
