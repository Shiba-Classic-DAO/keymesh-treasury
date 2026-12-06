# keymesh-treasury — architecture

> DAO multi-sig treasury wallet with rotating shares, stable Solana address, and a post-quantum hardened client stack.

## Design principles

1. **Stable address forever.** The treasury's Solana address never changes,
   regardless of how members come and go, how Lit's internal nodes rotate
   their shares, or how the underlying crypto primitives evolve. This is the
   product promise and the architectural invariant.

2. **PQ-hardened in every layer we control.** Storage, recovery material,
   inter-party communication, and off-chain attestations all use
   NIST-finalised post-quantum primitives (ML-KEM-768, ML-DSA-65) plus
   AES-256-GCM today. On-chain signatures remain bound to chain primitives
   (Ed25519 for Solana) until those chains adopt PQ.

3. **Migration-ready by abstraction.** Every signing operation, every
   encryption operation, every persisted artifact goes through versioned
   interfaces. Future primitive swaps are provider changes, not rewrites.

4. **No single-party custody.** The treasury's signing key lives inside Lit's
   decentralised network as a threshold-encrypted Wrapped Key. No member's
   device ever holds the full signing material. Lit's own nodes rotate their
   shares periodically (DKG resharing) — that's the "automatic" rotation
   layer.

5. **M-of-N approvals enforced in TEE.** Member approval thresholds are
   enforced inside a Lit Action running in the Trusted Execution Environment.
   The signing key is only decrypted for use when the policy is met.

## System diagram

```
┌────────────────────────────────────────────────────────────────────────────┐
│                              MEMBER DEVICES                                │
│                                                                            │
│  ┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐      │
│  │  Member A        │    │  Member B        │    │  Member N        │      │
│  │  ─────────────   │    │  ─────────────   │    │  ─────────────   │      │
│  │  React UI        │    │  React UI        │    │  React UI        │      │
│  │  PQ SecureStorage│    │  PQ SecureStorage│    │  PQ SecureStorage│      │
│  │  ML-DSA keypair  │    │  ML-DSA keypair  │    │  ML-DSA keypair  │      │
│  │  Solana keypair  │    │  Solana keypair  │    │  Solana keypair  │      │
│  └────────┬─────────┘    └────────┬─────────┘    └────────┬─────────┘      │
│           │                       │                       │                │
└───────────┼───────────────────────┼───────────────────────┼────────────────┘
            │                       │                       │
            │     (SIWS auth + signed approval records)     │
            │                       │                       │
            ▼                       ▼                       ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                          LIT PROTOCOL NETWORK                              │
│                          (Datil-test → Datil)                              │
│                                                                            │
│  PKP (secp256k1)  ──owns──▶  Solana Wrapped Key (Ed25519, encrypted)       │
│                                                                            │
│  ApprovalLitAction (IPFS-deployed):                                        │
│    inside TEE: verify M-of-N approvals → sign Solana tx → return           │
│                                                                            │
│  Internal: threshold shares of Wrapped Key across Lit nodes; periodic      │
│            DKG resharing.                                                  │
└─────────────────────────────────┬──────────────────────────────────────────┘
                                  │
                            (signed Solana tx)
                                  │
                                  ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                              SOLANA NETWORK                                │
│                                                                            │
│  Treasury address (stable):                                                │
│    Ed25519 pubkey derived from Lit Wrapped Key — same forever              │
│                                                                            │
│  All inbound/outbound transfers happen on this single address.             │
└────────────────────────────────────────────────────────────────────────────┘
```

## Components

### `src/lib/pq-crypto.ts`

The post-quantum primitives. Single source of truth for ML-KEM-768, ML-DSA-65,
AES-256-GCM, HKDF-SHA-256, and the versioned envelope format (`PqEnvelope`).

Use `sealToRecipient(pubkey, plaintext)` to encrypt anything destined for
another party (recovery shares, inter-member messages, backups). Use
`openEnvelope(secretkey, envelope)` to decrypt.

### `src/lib/secure-storage.ts`

PQ-hardened IndexedDB wrapper. Domain-separated keys derived from a root key,
which in turn comes from a user passphrase via HKDF (POC; production needs
Argon2id). All values encrypted with AES-256-GCM with the key+location bound
as additional authenticated data, so an attacker can't move ciphertexts
around to confuse the system.

### `src/lib/abstractions.ts`

The migration-ready interfaces:

- `SigningProvider` — produces signatures; reports `scheme`, `threshold`,
  `postQuantum` capabilities. Today's implementations: Lit PKP for chain ops
  (ECDSA→Ed25519), ML-DSA-65 for off-chain attestations. Tomorrow: threshold
  ML-DSA when Lit and chains support it.
- `EncryptionProvider` — same pattern for encryption.
- `ChainAdapter` — abstracts target chain. Today: Solana. Tomorrow: Ethereum,
  Bitcoin, etc. The treasury state model never names a chain directly.

### `src/lib/lit-client.ts`

Lit Protocol integration. Provides:

- `getLitClient(network)` — connect to Datil-dev / Datil-test / Datil.
- `mintTreasuryWallet()` — STUB; mints a PKP and attaches a Solana Wrapped Key.
- `APPROVAL_LIT_ACTION_SOURCE` — the Lit Action that enforces M-of-N approvals
  inside the TEE before permitting the Wrapped Key to sign.
- `signSolanaTxViaLit()` — STUB; calls `signTransactionWithEncryptedKey` from
  `@lit-protocol/wrapped-keys` after the approval action succeeds.

The two STUBs are the next-session work — the API shape is correct and
references the current Lit docs, but the actual SDK call wiring needs to be
filled in.

### `src/lib/solana-client.ts`

`SolanaChainAdapter` implementing `ChainAdapter`. Functional today for
balance reads, building System Program transfers, and broadcasting signed
transactions.

### `src/lib/treasury.ts`

State model: `TreasuryState` with members, threshold, epoch counter, proposal
queue. Pure functions (`addMember`, `removeMember`, `recordApproval`,
`markSubmitted`) for state transitions. Persists to `SecureStorage`.

## Transaction flow (end-to-end)

1. **Propose.** A member builds an unsigned Solana tx via
   `SolanaChainAdapter.buildTransfer()`, wraps it in a `TransactionProposal`,
   and shares the proposal id with other members (out-of-band: a Discord/
   Telegram link, or via a P2P channel in a later version).

2. **Approve.** Each member fetches the proposal, verifies the unsigned tx
   matches their expectation, and produces an `ApprovalRecord`:
   - Their Solana key signs the canonical proposal hash (`hashProposal`).
   - Their ML-DSA-65 key also signs it, for PQ-hardened off-chain attestation.

3. **Collect.** Approvals accumulate (via the same out-of-band channel, or a
   shared encrypted state mirror in a later version). Once `M` valid distinct
   approvals are present, status flips to `ready`.

4. **Sign in TEE.** Any member triggers `signSolanaTxViaLit(descriptor,
   sessionSigs, proposal, approvals)`. Inside Lit's TEE, the Lit Action:
   - Verifies the proposal hash matches what members signed.
   - Verifies each approval signature against the registered member pubkey.
   - Counts unique valid approvals.
   - If ≥ threshold, permits the Wrapped Key to be decrypted and the Solana
     tx to be signed.
   - Returns the signed transaction bytes.

5. **Broadcast.** `SolanaChainAdapter.submit(signedTx)` sends it to Solana.
   State updates to `submitted`, then `confirmed` once the chain confirms.

At no point does any device ever hold the treasury's private key.

## Migration path: today → post-quantum on-chain

When Solana (or any target chain) adopts a PQ signature scheme:

1. Lit Protocol adds threshold support for the new scheme — likely
   threshold ML-DSA-65 alongside existing Ed25519/ECDSA support.
2. We implement a new `SigningProvider` for the threshold-ML-DSA scheme.
3. For each treasury: an "authority transfer" transaction signed with the
   current Ed25519 Wrapped Key transfers control to a new ML-DSA Wrapped
   Key. The Solana address derived from the new public key is **deliberately
   the same** (for chains that support post-key-rotation addresses) or a
   new address is published as the migration target.
4. The treasury state's `wallet` descriptor is updated; older artifacts
   remain decodable via their `schemeVersion` markers.
5. User-side UX: one click, "upgrade to post-quantum signing." Everything
   else stays the same.

The `SigningProvider` abstraction is what makes this a swap rather than a
rewrite. The `VersionedArtifact` wrapper is what keeps history readable.

## Threat model (current scope)

In scope:
- An attacker who steals a member's device (encrypted IndexedDB, must break
  AES-256-GCM and brute-force the passphrase).
- An attacker who observes all network traffic (Lit Wrapped Key is encrypted
  on-network; AES is PQ-resistant).
- An attacker who compromises one Lit node (Lit's threshold network requires
  compromising > threshold nodes within a single resharing window).
- An attacker who tries to forge approvals (each approval is Solana-signed
  by the member; the Lit Action verifies in TEE).
- An attacker who tries to substitute the unsigned tx after approvals
  (proposals are hashed canonically; members sign the hash; substitution
  invalidates the hash).

Out of scope (today):
- A compromised member device participating in approvals (we assume members
  guard their own keys; recovery flows planned for Phase 2).
- A chain-level adversary breaking Ed25519 via quantum cryptanalysis (will
  require chain-level PQ migration; tracked in roadmap).
- Traffic analysis (members' coordination patterns are not concealed by the
  protocol; standard mitigations like Tor would layer on independently).

## What's left to build (next sessions)

1. **Auth flow** — SIWS / OAuth authentication producing Lit SessionSigs.
2. **Mint flow** — PKP minting + Wrapped Key generation, persisted to
   SecureStorage.
3. **Member onboarding** — generate ML-DSA keypair on first launch, register
   with the treasury.
4. **Proposal UI** — build/preview tx, share proposal id, show approval status.
5. **Approval UI** — verify and sign as a member, push approval to the state.
6. **Submit flow** — bundle approvals, call Lit, broadcast result.
7. **Lit Action deployment** — pin to IPFS, register with PKP permitted
   actions.
8. **Recovery shares** — generate cold recovery material under ML-KEM, allow
   member set reconstitution after loss.
9. **State sync** — currently SecureStorage is per-device; need a shared
   encrypted state channel (Arweave, IPFS, or a Solana account) so all
   members see the same proposal queue.

## Stack

| Layer | Choice |
|---|---|
| Build | Vite + React 18 + TypeScript |
| Styling | Tailwind CSS (custom dark theme) |
| Classical crypto | `@noble/curves` (secp256k1, Ed25519) |
| Post-quantum crypto | `@noble/post-quantum` (ML-KEM, ML-DSA) |
| Hashing | `@noble/hashes` (SHA-256, HKDF, HMAC) |
| Symmetric | WebCrypto AES-256-GCM |
| Storage | IndexedDB (browser native) |
| MPC / signing | `@lit-protocol/lit-node-client` + `@lit-protocol/wrapped-keys` |
| Chain | `@solana/web3.js` |
| Auth | SIWS (Sign-in With Solana) — coming next session |
