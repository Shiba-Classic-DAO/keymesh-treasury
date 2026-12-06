# keymesh-treasury

> A DAO multi-sig treasury wallet with rotating shares, a stable Solana address, and a post-quantum hardened client stack.

This is the **foundation skeleton** for the product we sketched out. See
[`ARCHITECTURE.md`](./ARCHITECTURE.md) for the design in full.

> **Status, December 2026: the Lit Protocol layer is obsolete.** This snapshot was built in
> May 2026 against Lit's Datil network. Lit has since retired Datil and deprecated the v7 SDK
> used here, and its successor runs signing on a single machine, which conflicts with this
> project's rule that no single party holds the keys. The signing layer is being rebuilt on
> [Squads v4](https://github.com/Squads-Protocol/v4), an audited Solana multisig. Still valid:
> the post-quantum crypto layer, `SecureStorage`, the abstractions, the Solana chain adapter
> and the treasury state model. No funds were ever held: PKP minting and signing were stubs.
>
> The SDK tests pass (42). The web app tests in this snapshot need `@testing-library/dom`
> added as a dev dependency.
>
> The concept behind this code is described in the paper
> [Rotating Shares, Stable Address](https://github.com/Shiba-Classic-DAO/research/tree/main/rotating-shares).
> This is a proof of concept: not audited, not for real funds.

## Licence

[Apache License 2.0](LICENSE).

## Status

**Implemented and self-tested:**
- Post-quantum crypto: ML-KEM-768, ML-DSA-65, AES-256-GCM, HKDF
- PQ envelope format with schema versioning for graceful migration
- `SecureStorage`: encrypted IndexedDB with domain-separated keys
- Migration-ready abstractions: `SigningProvider`, `EncryptionProvider`, `ChainAdapter`
- Solana chain adapter: balance, build transfer, submit
- Treasury state model: members, proposals, approvals, epochs
- Lit Action source template for M-of-N approval enforcement in TEE

**Stubbed — to fill in next session:**
- Lit PKP minting + Solana Wrapped Key attachment
- SIWS authentication and session signature generation
- Lit Action IPFS deployment + PKP permission grant
- `signSolanaTxViaLit` wired to `@lit-protocol/wrapped-keys`
- Member onboarding UI + per-device ML-DSA keypair generation
- Proposal queue UI + cross-member approval flow
- Recovery share generation + cold-storage export

## Quickstart

```bash
npm install
npm run dev
```

Open http://localhost:5173. The UI runs four PQ smoke tests on load —
ML-KEM envelope round trip, ML-DSA sign/verify, SecureStorage round trip,
and WebCrypto randomness. All four must pass green before continuing.

## What's the USP

Three things, layered:

1. **Stable Solana address forever.** Members can rotate, Lit's nodes
   internally reshare their threshold material, and the underlying
   cryptography can be upgraded — the treasury's on-chain identity never
   changes. Receivable funds, listed in directories, mentioned in contracts
   — all still valid years from now.

2. **Rotating shares, no single point of compromise.** The treasury's
   signing key is threshold-encrypted across Lit's decentralised network.
   No one device holds it. Member approvals are gated M-of-N inside a
   Trusted Execution Environment. Lit's internal nodes periodically reshare
   their fragments (DKG resharing). The combined story: shares rotate at
   multiple layers, address stays put.

3. **Post-quantum hardened where it matters today.** Everything the client
   stack controls — storage at rest, recovery materials, inter-member
   attestations — uses NIST PQC primitives (ML-KEM-768, ML-DSA-65) plus
   AES-256-GCM, which is itself quantum-resistant. On-chain signatures
   remain Ed25519 because Solana requires it; when Solana adds a PQ
   signature scheme, the abstraction layer makes the swap a one-day job
   rather than a one-year migration.

## Stack

- Vite + React 18 + TypeScript + Tailwind CSS
- `@noble/post-quantum` for ML-KEM and ML-DSA
- `@noble/hashes` for SHA-256, HKDF, HMAC
- WebCrypto for AES-256-GCM
- `@lit-protocol/lit-node-client` and `@lit-protocol/wrapped-keys` (v7+)
- `@solana/web3.js` for chain interaction
- IndexedDB for encrypted local persistence

## Project layout

```
keymesh-treasury/
├── ARCHITECTURE.md          ← design and threat model
├── README.md                ← you are here
├── src/
│   ├── App.tsx              ← skeleton UI with PQ smoke tests
│   ├── main.tsx
│   ├── index.css
│   └── lib/
│       ├── pq-crypto.ts     ← ML-KEM, ML-DSA, AES-GCM, HKDF, envelopes
│       ├── secure-storage.ts ← encrypted IndexedDB
│       ├── abstractions.ts  ← SigningProvider, EncryptionProvider, ChainAdapter
│       ├── lit-client.ts    ← Lit PKP + Wrapped Keys (2 STUBs marked)
│       ├── solana-client.ts ← Solana RPC adapter (working)
│       └── treasury.ts      ← state model
```

## Next session

The two STUBs in `src/lib/lit-client.ts` are the work for next time —
`mintTreasuryWallet` and `signSolanaTxViaLit`. The Lit SDK changes between
versions, so the right play is to:

1. Open the current Lit docs (`https://developer.litprotocol.com`).
2. Run their "first signing request" walkthrough locally to confirm the
   current SDK shape.
3. Replace the two STUB bodies with the actual SDK calls.
4. Build the member onboarding UI on top.

Everything below the Lit layer (PQ crypto, storage, abstractions, chain
adapter) is solid and can be relied on while iterating above.

## License & disclaimer

Educational / pre-production code. **Do not use for real treasury funds
without a proper security audit.** Once the Lit integration is wired up and
the UI is feature-complete, the natural audit scope is:

- The PQ crypto layer (key derivation chains, envelope format, storage)
- The Lit Action source code
- The state machine in `treasury.ts`
- The session/authentication flow

Estimated audit cost: 10–25k€ for an external pentest of integration code
(NOT the underlying Lit Protocol or `@noble/post-quantum`, which are already
audited).
