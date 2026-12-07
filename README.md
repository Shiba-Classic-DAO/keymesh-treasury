# keymesh-treasury

> A DAO treasury on Solana where no single member can move funds: M-of-N approval through a
> Squads v4 multisig, a treasury address that survives member changes, and a post-quantum
> hardened client stack.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the design in full.

> **Status, December 2026: the signing layer is rebuilt on Squads v4.** This snapshot was
> first built in May 2026 against Lit Protocol's Datil network. Lit has since retired Datil
> and deprecated the v7 SDK, so the Lit layer is gone: `lit-client.ts`, the `lit-action`
> package, every `@lit-protocol/*` dependency and `ethers`.
>
> What changed:
>
> - The treasury is a [Squads v4](https://github.com/Squads-Protocol/v4) multisig, used
>   through the official SDK `@sqds/multisig` 2.1.4. Funds sit in the multisig's vault PDA,
>   which is the treasury address. Create, propose, approve and execute work behind the
>   `MultisigProvider` interface; the UI never imports Squads.
> - Each approval is two signatures: the member's Ed25519 wallet signature on chain (this is
>   what Squads checks and what moves funds), plus an ML-DSA-65 attestation over
>   (multisig, transaction index, instruction hash) that is stored so the approval stays
>   provable later.
> - The state sync only adopts state signed by a member this device already trusts, and a
>   change of members or threshold needs M-of-N member signatures.
>
> Still in place: the post-quantum crypto layer, `SecureStorage`, the abstractions, the
> Solana chain adapter and the treasury state model. No funds were ever held.
>
> Tests: SDK 85, web app 42, all passing.
>
> **Devnet run, 6 December 2026:** `packages/sdk/scripts/devnet-demo.ts` completed the full
> flow on Solana devnet: create a 2-of-3 multisig, fund the vault, propose a 0.01 SOL transfer,
> approve twice with ML-DSA attestations, execute. Both approvals passed the check that the
> instruction hash read from chain equals the one shown to the member, so the local and
> on-chain hashes match. The ML-DSA quorum was 2 of 2. Proposal:
> [4EA2uLCm…](https://explorer.solana.com/tx/4EA2uLCmphUEJz4dNhuydz42MG674LiDudyseevLnPoe4oaqsekXa5dQkVwAupxZa94eXS1uYRcm2dSkabfdSD7F?cluster=devnet), execution: [4T5GVSft…](https://explorer.solana.com/tx/4T5GVSftZHYoBpnEaSQM82vRtj2YoBLcRyS94ph6PdEAoQgrDDwHU9pRbMLaC7gYaZqiS6rNwj1fQeSqSSSdDCv1?cluster=devnet), both finalized without error.
> The public devnet faucet answers HTTP 410, so the run was funded from an existing devnet
> wallet via `FUNDER_KEYPAIR`; leftover SOL went back to it.
>
> The concept behind this code is described in the paper
> [Rotating Shares, Stable Address](https://github.com/Shiba-Classic-DAO/research/tree/main/rotating-shares).
> This is a proof of concept: not audited, not for real funds.

## Demo container

The web app ships as a container image for a hosted demo. It runs against Solana devnet only,
holds no real funds, and says so in a banner on every screen.

```sh
docker run --rm --read-only --tmpfs /tmp -p 8080:8080 ghcr.io/shiba-classic-dao/keymesh-treasury:edge
```

Then open <http://localhost:8080>. `/healthz` answers `ok` for health checks.

- `:edge` follows `main`, `:sha-<commit>` names one build, `:X.Y.Z` comes from a `vX.Y.Z` tag.
- The image is static files behind an unprivileged nginx on port 8080. It runs with a
  read-only root file system; only `/tmp` must be writable.
- Build it yourself with `docker build -t keymesh-treasury .`. Pull requests build the image in
  CI without publishing it.

## Contributing

Issues and pull requests are welcome; start with [`CONTRIBUTING.md`](CONTRIBUTING.md).
Report security problems privately as described in [`SECURITY.md`](SECURITY.md).

## Licence

[Apache License 2.0](LICENSE).

## Status

**Implemented and tested:**

- Post-quantum crypto: ML-KEM-768, ML-DSA-65, AES-256-GCM, HKDF
- PQ envelope format with schema versioning
- `SecureStorage`: encrypted IndexedDB with domain-separated keys
- Abstractions: `SigningProvider`, `EncryptionProvider`, `ChainAdapter`, `MultisigProvider`
- Squads v4 adapter: create multisig, derive the vault PDA, propose a SOL transfer, approve,
  execute (unit tests run the real SDK builders against an in-memory connection)
- ML-DSA-65 approval attestations and a quorum check that takes members and threshold from
  the on-chain multisig account
- Encrypted state sync with signer, schema and M-of-N config checks, stored in an SPL Record
  account (until 06.12.2026 it used Memo transactions and could not actually be sent; see
  `ARCHITECTURE.md`)
- Member onboarding with a per-device ML-DSA keypair, recovery share export and import

**Not done yet:**

- Smaller state. A realistic state (3 members, 5 proposals) measured 270 KB on devnet:
  329 transactions and 0.7 SOL rent, refunded on close. Dropping the per-approval key,
  binary encoding and pruning finished proposals are the next steps.
- Changing members or threshold after creation. On Squads this is a config transaction
  voted M-of-N; the UI does not offer it yet.
- Collecting invitees' keys in the app. The SDK has key cards (`member-keys.ts`): the
  invitee signs its new ML-DSA and ML-KEM keys with its wallet and with the ML-DSA key,
  an existing member applies the card and publishes the state, and a synced state that
  only fills empty key slots is accepted without M-of-N. The app does not create or
  import cards yet, so invited members still have no `pqPublicKey` there.
- Rotating the state-sync key when a member leaves (see "Security notes").

## Quickstart

```bash
npm install
npm run dev
```

Open http://localhost:5173 and connect a devnet wallet (Phantom). Creating the treasury
sends a real devnet transaction, so the wallet needs devnet SOL.

```bash
npm run typecheck
npm run lint
npm test
npm run demo:devnet --workspace=packages/sdk   # devnet only, throwaway keys in memory
```

The screenshots in the repo root show the May 2026 UI, including the old "MPC · Lit
Datil-test" header. That header no longer exists in the code.

## What's the USP

1. **A treasury address that survives member changes.** Funds live in the Squads vault, a
   program-derived address (PDA). Its seeds are `"multisig"`, the multisig account address,
   `"vault"` and the vault index
   ([`seeds.rs`](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/state/seeds.rs#L7),
   [`vault_transaction_execute.rs` L101-107](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/vault_transaction_execute.rs#L101-L107)).
   Members are added or removed with a Squads config transaction (`AddMember` /
   `RemoveMember`,
   [`config_transaction.rs` L43-49](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/state/config_transaction.rs#L43-L49)),
   which edits the existing multisig account in place
   ([`config_transaction_execute.rs` L113-123](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/config_transaction_execute.rs#L113-L123)).
   The multisig address does not change, so the vault address does not change either. This
   holds for as long as the treasury stays on this multisig; a move to another multisig or
   program would mean a new address.

2. **No single point of compromise.** Every payment needs M distinct member approvals,
   checked by the Squads program on chain. The multisig is created without a config
   authority, so no single key can change members or the threshold; that takes an M-of-N
   config transaction too (Squads source lines are cited in `ARCHITECTURE.md`).

3. **Post-quantum hardened where the client is in control.** Storage at rest, recovery
   material, state sync and approval attestations use NIST PQC primitives (ML-KEM-768,
   ML-DSA-65) plus AES-256-GCM. **On-chain security is Ed25519.** Every Squads approval and
   every Solana transaction is an Ed25519 signature, and that stays so until Solana supports
   a post-quantum signature scheme. The ML-DSA attestations do not protect funds today; they
   make each approval provable later, independent of Ed25519.

## About Squads v4

Facts here come from the installed package and the official repository:

- Program id `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`: the `PROGRAM_ADDRESS` export of
  `@sqds/multisig` 2.1.4 (`lib/generated/index.d.ts`), and the mainnet-beta and devnet
  address listed in the [Squads v4 README](https://github.com/Squads-Protocol/v4#program-smart-contract-addresses).
  The devnet account was checked to exist and be executable on 6 December 2026.
- API: the SDK's own type declarations (`lib/rpc`, `lib/transactions`, `lib/instructions`,
  `lib/accounts.d.ts`, `lib/pda.d.ts`) and the
  [package README](https://www.npmjs.com/package/@sqds/multisig).
- Audits: the official repository publishes reports by Certora, Neodyme, OtterSec and Trail
  of Bits in its
  [`audits/` folder](https://github.com/Squads-Protocol/v4/tree/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/audits).
  Those reports cover the Squads program, not this project.

## Stack

- Vite + React 18 + TypeScript + Tailwind CSS
- `@sqds/multisig` 2.1.4 (Squads v4) for M-of-N custody
- `@noble/post-quantum` for ML-KEM and ML-DSA
- `@noble/hashes` for SHA-256, HKDF, HMAC
- WebCrypto for AES-256-GCM
- `@solana/web3.js` and the Solana wallet adapter
- IndexedDB for encrypted local persistence

## Project layout

```
keymesh-treasury/
├── ARCHITECTURE.md                 design and threat model
├── apps/web/                       React UI (screens, hooks)
│   └── src/hooks/useMultisig.ts    builds the MultisigProvider for the connected wallet
└── packages/sdk/
    ├── scripts/devnet-demo.ts      create → propose → approve ×2 → execute on devnet
    └── src/
        ├── abstractions.ts         SigningProvider, EncryptionProvider, ChainAdapter, MultisigProvider
        ├── squads-adapter.ts       Squads v4 adapter, instruction hash
        ├── approval-attestation.ts ML-DSA-65 approval attestations and quorum check
        ├── pq-crypto.ts            ML-KEM, ML-DSA, AES-GCM, HKDF, envelopes
        ├── secure-storage.ts       encrypted IndexedDB
        ├── state-sync.ts           encrypted state sync with trust checks
        ├── recovery.ts             Shamir recovery shares
        ├── solana-client.ts        Solana RPC adapter
        └── treasury.ts             state model and treasury types
```

## Security notes

- The local proposal status (`pending` / `ready`) is a display hint. Whether a payment may
  run is decided by the on-chain Squads proposal; `execute` checks it, and the members and
  threshold it counts against, on chain.
- An approval attestation is verified with the ML-DSA key from the local member registry,
  never with the key a record carries.
- The state-sync key is shared by all members and is not rotated when a member is removed,
  so a removed member can still read later state (not write it). Rotating it needs a way to
  hand the new key to each remaining member, sealed to their ML-KEM key. Members carry
  that key now (`kemPublicKey`); the sealing is not built yet.
- The first valid key card for an empty slot wins. Whoever holds the wallet key of a
  member without PQ keys can occupy that slot; the members undo it only by M-of-N.
- The state-sync account's secret key is part of the shared state. That is acceptable for a
  devnet proof of concept only.

## Licence & disclaimer

Educational, pre-production code. **Do not use for real treasury funds without a security
audit of this integration.** The natural audit scope is the PQ crypto layer, the approval
attestation format, the state sync trust rules, the Squads adapter and the state machine in
`treasury.ts`.
