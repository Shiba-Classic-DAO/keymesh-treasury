import { useEffect, useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  approveWithAttestation,
  type MultisigProvider,
  type TreasuryState,
  type ApprovalRecord,
  type ProposalStatus,
  type SyncStatus,
} from '@keymesh/sdk';
import type { MemberIdentity } from '../hooks/useMemberIdentity';
import { useMultisig } from '../hooks/useMultisig';
import { executableAt, isTimeLocked } from '../lib/time-lock';

/** What the chain says about one ready proposal: its approval time and the multisig lock. */
interface LockInfo {
  transactionIndex: string;
  approvedAt?: number;
  timeLockSeconds: number;
}

const statusColor: Record<ProposalStatus, string> = {
  pending: 'text-accent-amber',
  ready: 'text-accent-lime',
  submitted: 'text-accent-cyan',
  confirmed: 'text-accent-lime',
  failed: 'text-accent-rust',
  expired: 'text-ink-500',
};

const statusLabel: Record<ProposalStatus, string> = {
  pending: 'Pending',
  ready: 'Ready',
  submitted: 'Submitted',
  confirmed: 'Confirmed',
  failed: 'Failed',
  expired: 'Expired',
};

const syncStatusColor: Record<SyncStatus, string> = {
  idle: 'text-accent-lime',
  syncing: 'text-accent-amber',
  offline: 'text-ink-500',
  error: 'text-accent-rust',
};

const syncStatusLabel: Record<SyncStatus, string> = {
  idle: 'Synced',
  syncing: 'Syncing…',
  offline: 'Offline',
  error: 'Sync Error',
};

interface DashboardScreenProps {
  treasuryState: TreasuryState;
  identity: MemberIdentity;
  syncStatus: SyncStatus;
  onRefresh: () => Promise<void>;
  createProposal: (
    multisig: MultisigProvider | null,
    to: string,
    amountSol: number,
  ) => Promise<TreasuryState>;
  approveProposal: (proposalId: string, approval: ApprovalRecord) => Promise<TreasuryState>;
  submitProposal: (proposalId: string, signature: string) => Promise<TreasuryState>;
  onExport: () => void;
}

export function DashboardScreen({
  treasuryState,
  identity,
  syncStatus,
  onRefresh,
  createProposal,
  approveProposal,
  submitProposal,
  onExport,
}: DashboardScreenProps) {
  const wallet = useWallet();
  const multisig = useMultisig(treasuryState.wallet.multisigAddress);
  const [showForm, setShowForm] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');
  const [lockInfo, setLockInfo] = useState<LockInfo | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const proposals = Object.values(treasuryState.proposals).sort(
    (a, b) => b.proposal.proposedAt - a.proposal.proposedAt,
  );

  const selected = selectedId ? treasuryState.proposals[selectedId] : null;
  const readyIndex = selected?.status === 'ready' ? selected.proposal.transactionIndex : null;

  // Load the approval time and the lock only for a selected ready proposal.
  // A failed load leaves the button enabled: execute() and the chain still enforce the lock.
  useEffect(() => {
    if (!multisig || readyIndex === null) return;
    const provider = multisig;
    const index = readyIndex;
    let cancelled = false;
    async function loadLock() {
      try {
        const [info, config] = await Promise.all([
          provider.proposalInfo(BigInt(index)),
          provider.readConfig(),
        ]);
        if (cancelled) return;
        setLockInfo({
          transactionIndex: index,
          approvedAt: info.approvedAt,
          timeLockSeconds: config.timeLockSeconds,
        });
        setNow(Math.floor(Date.now() / 1000));
      } catch {
        if (!cancelled) setLockInfo(null);
      }
    }
    void loadLock();
    return () => {
      cancelled = true;
    };
  }, [multisig, readyIndex]);

  // Re-render once a minute so a lock that ends while the dashboard is open unlocks by itself.
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Ignore a result that belongs to another selection.
  const lock = lockInfo && lockInfo.transactionIndex === readyIndex ? lockInfo : null;
  const lockedUntil =
    lock?.approvedAt !== undefined && isTimeLocked(lock.approvedAt, lock.timeLockSeconds, now)
      ? executableAt(lock.approvedAt, lock.timeLockSeconds)
      : null;

  const myPubkey = wallet.publicKey?.toBase58() ?? identity.solanaPubkey;
  const hasApproved = (ps: (typeof proposals)[number]) =>
    ps.approvals.some((a) => a.memberPubkey === myPubkey);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!recipient.trim() || !amount.trim()) return;
    setError('');
    setIsBusy(true);
    try {
      await createProposal(multisig, recipient.trim(), Number(amount));
      setRecipient('');
      setAmount('');
      setShowForm(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleApprove(proposalId: string) {
    setError('');
    setIsBusy(true);
    try {
      const ps = treasuryState.proposals[proposalId];
      if (!ps) throw new Error('Proposal not found');
      if (!multisig || !wallet.publicKey) throw new Error('Wallet not connected');

      // On-chain approval (Ed25519 wallet signature via Squads) plus the
      // ML-DSA-65 attestation over (multisig, tx index, instruction hash).
      // Refused if the stored transaction differs from the one shown here.
      const approval = await approveWithAttestation(
        multisig,
        BigInt(ps.proposal.transactionIndex),
        {
          solanaPubkey: myPubkey,
          pqPublicKey: identity.pqPublicKey,
          pqSecretKey: identity.pqSecretKey,
        },
        ps.proposal.instructionHash,
      );

      await approveProposal(proposalId, approval);
      await onRefresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleSubmit(proposalId: string) {
    setError('');
    setIsBusy(true);
    try {
      const ps = treasuryState.proposals[proposalId];
      if (!ps) throw new Error('Proposal not found');
      if (!multisig) throw new Error('Wallet not connected');

      // The local status is only a hint; execute() checks the on-chain
      // proposal status and the on-chain threshold before sending.
      const signature = await multisig.execute(BigInt(ps.proposal.transactionIndex));

      await submitProposal(proposalId, signature);
      await onRefresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-ink-950 px-4 py-10">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="mx-auto max-w-4xl"
      >
        <header className="flex items-start justify-between border-b border-ink-700 pb-6">
          <div>
            <h1 className="font-serif text-3xl italic text-ink-100">keymesh · treasury</h1>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ink-500">
              DAO Treasury Dashboard
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`font-mono text-[10px] uppercase tracking-widest ${syncStatusColor[syncStatus]}`}
            >
              {syncStatusLabel[syncStatus]}
            </span>
            <button
              onClick={onExport}
              className="rounded-md border border-accent-cyan/30 bg-ink-900 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-accent-cyan transition hover:bg-accent-cyan/10"
            >
              Backup / Recovery
            </button>
          </div>
        </header>

        <section className="mt-8 grid gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
            <p className="font-mono text-[10px] uppercase tracking-widest text-ink-500">
              Treasury Vault (Squads v4)
            </p>
            <p className="mt-2 font-mono text-sm text-accent-cyan">
              {treasuryState.wallet.solanaAddress.slice(0, 16)}…
            </p>
          </div>
          <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
            <p className="font-mono text-[10px] uppercase tracking-widest text-ink-500">
              Threshold
            </p>
            <p className="mt-2 font-mono text-sm text-accent-lime">
              {treasuryState.threshold} of {treasuryState.members.length}
            </p>
          </div>
          <div className="rounded-xl border border-ink-700 bg-ink-900/40 p-5">
            <p className="font-mono text-[10px] uppercase tracking-widest text-ink-500">
              Proposals
            </p>
            <p className="mt-2 font-mono text-sm text-accent-violet">
              {Object.keys(treasuryState.proposals).length} active
            </p>
          </div>
        </section>

        <section className="mt-8 rounded-xl border border-ink-700 bg-ink-900/40 p-6">
          <h2 className="font-serif text-xl italic text-ink-100">Members</h2>
          <ul className="mt-4 space-y-2">
            {treasuryState.members.map((m) => (
              <li
                key={m.solanaPubkey}
                className="flex items-center justify-between rounded-md border border-ink-800 bg-ink-950/50 px-4 py-3"
              >
                <span className="font-mono text-sm text-ink-100">{m.label}</span>
                <span className="font-mono text-[11px] text-ink-400">
                  {m.solanaPubkey.slice(0, 16)}…
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8 rounded-xl border border-ink-700 bg-ink-900/40 p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-xl italic text-ink-100">Proposal Queue</h2>
            <button
              onClick={() => setShowForm((s) => !s)}
              className="rounded-md border border-accent-violet/40 bg-ink-900 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-accent-violet transition hover:bg-accent-violet/10"
            >
              {showForm ? 'Close' : 'New Proposal'}
            </button>
          </div>

          <AnimatePresence>
            {showForm && (
              <motion.form
                key="form"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                onSubmit={handleCreate}
                className="mt-4 space-y-4 overflow-hidden"
              >
                <div>
                  <label className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
                    Recipient Address
                  </label>
                  <input
                    type="text"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    placeholder="Solana address…"
                    className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                    required
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase tracking-widest text-ink-400">
                    Amount (SOL)
                  </label>
                  <input
                    type="number"
                    step="0.000000001"
                    min="0"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.0"
                    className="mt-2 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-ink-100 outline-none focus:border-accent-violet"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10 disabled:opacity-50"
                >
                  {isBusy ? 'Creating…' : 'Create Proposal'}
                </button>
              </motion.form>
            )}
          </AnimatePresence>

          <div className="mt-6 space-y-3">
            {proposals.length === 0 && (
              <p className="font-mono text-[11px] text-ink-400">No proposals yet.</p>
            )}
            {proposals.map((ps) => (
              <div
                key={ps.proposal.proposalId}
                onClick={() => setSelectedId(ps.proposal.proposalId)}
                className={`cursor-pointer rounded-md border px-4 py-3 transition ${
                  selectedId === ps.proposal.proposalId
                    ? 'border-accent-violet bg-accent-violet/5'
                    : 'border-ink-800 bg-ink-950/50 hover:border-ink-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <p className="font-mono text-sm text-ink-100">{ps.proposal.description}</p>
                  <span
                    className={`font-mono text-[10px] uppercase tracking-widest ${statusColor[ps.status]}`}
                  >
                    {statusLabel[ps.status]}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-ink-400">
                  {ps.approvals.length} / {ps.proposal.threshold} approvals · Proposed by{' '}
                  {ps.proposal.proposedBy.slice(0, 12)}…
                </p>
              </div>
            ))}
          </div>

          <AnimatePresence>
            {selected && (
              <motion.div
                key="detail"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                className="mt-6 rounded-md border border-ink-600 bg-ink-950/60 p-5"
              >
                <h3 className="font-serif text-lg italic text-ink-100">
                  {selected.proposal.description}
                </h3>
                <div className="mt-3 space-y-2 font-mono text-[11px] text-ink-400">
                  <p>
                    <span className="text-ink-500">Treasury:</span>{' '}
                    {selected.proposal.treasuryAddress}
                  </p>
                  <p>
                    <span className="text-ink-500">Proposed by:</span>{' '}
                    {selected.proposal.proposedBy}
                  </p>
                  <p>
                    <span className="text-ink-500">Threshold:</span> {selected.proposal.threshold}{' '}
                    of {selected.proposal.totalMembers}
                  </p>
                  <p>
                    <span className="text-ink-500">Squads tx index:</span>{' '}
                    {selected.proposal.transactionIndex}
                  </p>
                  <p>
                    <span className="text-ink-500">Instruction hash:</span>{' '}
                    {selected.proposal.instructionHash.slice(0, 24)}…
                  </p>
                </div>

                <div className="mt-4">
                  <p className="font-mono text-[10px] uppercase tracking-widest text-ink-500">
                    Approvals
                  </p>
                  <ul className="mt-2 space-y-1">
                    {selected.approvals.length === 0 && (
                      <li className="font-mono text-[11px] text-ink-400">None yet.</li>
                    )}
                    {selected.approvals.map((a) => (
                      <li key={a.memberPubkey} className="font-mono text-[11px] text-ink-300">
                        {a.memberPubkey.slice(0, 16)}… at {new Date(a.signedAt).toLocaleString()}
                        {a.pqSignature && (
                          <span className="ml-2 text-accent-cyan">[PQ-signed]</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-4 flex gap-3">
                  {selected.status === 'pending' && !hasApproved(selected) && (
                    <button
                      onClick={() => handleApprove(selected.proposal.proposalId)}
                      disabled={isBusy || !wallet.publicKey}
                      className="rounded-md border border-accent-lime/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-lime transition hover:bg-accent-lime/10 disabled:opacity-50"
                    >
                      Approve
                    </button>
                  )}
                  {selected.status === 'ready' && (
                    <button
                      onClick={() => handleSubmit(selected.proposal.proposalId)}
                      disabled={isBusy || lockedUntil !== null}
                      className="rounded-md border border-accent-cyan/40 bg-ink-900 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-accent-cyan transition hover:bg-accent-cyan/10 disabled:opacity-50"
                    >
                      Execute via Squads
                    </button>
                  )}
                  {lockedUntil !== null && (
                    <span className="self-center font-mono text-[10px] tracking-widest text-accent-amber">
                      Executable from {new Date(lockedUntil * 1000).toLocaleString()}
                    </span>
                  )}
                  {hasApproved(selected) && selected.status === 'pending' && (
                    <span className="self-center font-mono text-[10px] uppercase tracking-widest text-accent-lime">
                      You approved
                    </span>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {error && (
          <p className="mt-6 rounded-md border border-accent-rust/30 bg-accent-rust/10 p-3 font-mono text-[11px] text-accent-rust">
            {error}
          </p>
        )}
      </motion.div>
    </div>
  );
}
