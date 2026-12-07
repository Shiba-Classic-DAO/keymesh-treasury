/** Always-visible notice: the app talks to Solana devnet only and holds no real funds. */
export function DevnetBanner() {
  return (
    <div
      role="note"
      className="sticky top-0 z-50 w-full border-b border-amber-500/40 bg-amber-950/90 px-4 py-2 text-center font-mono text-[11px] uppercase tracking-widest text-amber-200"
    >
      Demo on Solana devnet · no real funds · proof of concept, not audited
    </div>
  );
}
