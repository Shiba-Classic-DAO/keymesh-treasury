# keymesh-treasury — architecture

> DAO treasury on Solana: M-of-N approval through a Squads v4 multisig, a treasury address
> that survives member changes, and a post-quantum hardened client stack.

## Design principles

1. **Stable treasury address.** The treasury address is the Squads vault PDA. It is derived
   from the multisig account address and a vault index, and member or threshold changes
   edit that multisig account in place, so the address stays the same while the treasury
   remains on that multisig. Sources are cited in the README ("What's the USP").

2. **No single-party custody.** Funds move only after M distinct members approved a
   proposal on chain. The Squads program enforces membership, permissions and the
   threshold. The multisig is created without a config authority, so changing members or
   the threshold also needs an M-of-N vote: a missing authority is stored as the default
   key ([`multisig_create.rs` L88](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/multisig_create.rs#L88)), the direct
   config instructions need the authority as signer
   ([`multisig_config.rs` L57-58](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/multisig_config.rs#L57-L58)), and config
   transactions, which are voted like payments, are only allowed when the authority is the
   default key ([`config_transaction_create.rs` L47-52](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/config_transaction_create.rs#L47-L52)).

3. **PQ-hardened in every layer we control.** Storage, recovery material, state sync and
   approval attestations use NIST post-quantum primitives (ML-KEM-768, ML-DSA-65) plus
   AES-256-GCM. **On-chain signatures are Ed25519** (wallet signatures checked by Solana and
   the Squads program). They are not post-quantum, and stay so until Solana adopts a PQ
   signature scheme.

4. **Migration-ready by abstraction.** Signing, encryption, the chain and the multisig all
   sit behind versioned interfaces. Swapping a primitive or a custody backend is a provider
   change, not a rewrite. The Lit Protocol backend of May 2026 was replaced this way.

5. **The chain is the authority.** Members, threshold and proposal status are read from the
   on-chain multisig and proposal accounts. Local state mirrors them for display and never
   gates a payment.

## Layers

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ apps/web  (React UI)                                                         │
│   screens: Onboarding · TreasurySetup · Dashboard · Recovery                 │
│   hooks:   useMultisig (wallet → MultisigProvider) · useTreasury · ...       │
│   imports only @keymesh/sdk; never @sqds/multisig                            │
└───────────────┬───────────────────────────────┬──────────────────────────────┘
                │ MultisigProvider              │ TreasuryState, SecureStorage,
                │ approveWithAttestation        │ SolanaStateSync
┌───────────────▼───────────────────────────────▼──────────────────────────────┐
│ packages/sdk                                                                 │
│                                                                              │
│  abstractions.ts      SigningProvider · EncryptionProvider · ChainAdapter    │
│                       MultisigProvider · TransactionSigner                   │
│                                                                              │
│  squads-adapter.ts    SquadsMultisigAdapter implements MultisigProvider      │
│                       create · vault PDA · propose · approve · execute       │
│                       instruction hash (canonical encoding + SHA-256)        │
│                                                                              │
│  approval-attestation ML-DSA-65 over (multisig, tx index, instruction hash)  │
│                       quorum check against on-chain members/threshold        │
│                                                                              │
│  state-sync.ts        AES-GCM blob + ML-DSA signature, trust checks          │
│  treasury.ts          state model and types                                  │
│  pq-crypto.ts · secure-storage.ts · recovery.ts · solana-client.ts           │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ @sqds/multisig 2.1.4 builders, signed by the member wallet
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ Solana                                                                       │
│  Squads v4 program  SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf              │
│    Multisig account (members, threshold, tx index)                           │
│    VaultTransaction + Proposal accounts per payment                          │
│    Vault PDA = treasury address (holds the funds)                            │
│  SPL Record program: one data account with the encrypted state-sync blob     │
└──────────────────────────────────────────────────────────────────────────────┘
```

## Components

### `pq-crypto.ts`

ML-KEM-768, ML-DSA-65, AES-256-GCM, HKDF-SHA-256 and the versioned envelope format
(`PqEnvelope`). `sealToRecipient` / `openEnvelope` for anything sent to another party.

### `secure-storage.ts`

PQ-hardened IndexedDB wrapper. Domain-separated keys derived from a root key, which comes
from a passphrase via HKDF (POC; production needs Argon2id). Values are AES-256-GCM
encrypted with key and location bound as additional data.

### `abstractions.ts`

- `SigningProvider`, `EncryptionProvider`: crypto behind capability-reporting interfaces.
- `ChainAdapter`: the target chain.
- `MultisigProvider`: M-of-N custody. `createMultisig`, `vaultAddress`, `readConfig`,
  `proposeTransfer`, `instructionHash`, `approve`, `proposalInfo`, `execute`.
- `TransactionSigner`: one member's signer. In the browser it wraps the wallet adapter's
  `signTransaction`; in scripts and tests, `keypairSigner(Keypair)`.

### `squads-adapter.ts`

`SquadsMultisigAdapter` builds every transaction with the `@sqds/multisig` builders
(`transactions.*`, `instructions.*`) and has the member's wallet sign it.

- **Create:** `multisigCreateV2` with a fresh `createKey`, `configAuthority: null`,
  `timeLock: 0`, all members with full permissions. The fee treasury is read from the
  on-chain `ProgramConfig` account. The threshold is checked against the member count first.
- **Propose:** `vault_transaction_create` + `proposal_create` in one transaction, at the
  next transaction index read from the multisig account. The wrapped message is a System
  Program transfer out of the vault PDA.
- **Approve:** `proposal_approve`, signed by the member.
- **Execute:** refused unless the on-chain proposal is `Approved` and at least the on-chain
  threshold of current voters is in its approval list; then `vault_transaction_execute`.
- **Instruction hash:** SHA-256 over a length-prefixed, domain-tagged encoding of the vault
  transaction message (signer counts, account keys, compiled instructions, lookups). It is
  computed from the stored `VaultTransaction` account, and before creation from the bytes
  the SDK sends. The two agree because the program deserialises the sent message and copies
  it field by field after bounds checks, without reordering
  ([`vault_transaction_create.rs` L80-81, L120](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/vault_transaction_create.rs#L80-L120),
  [`vault_transaction.rs` L134-194](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/state/vault_transaction.rs#L134-L194)). The unit test
  only checks that the encoder gives the same hash for the SDK-decoded message and for a
  `VaultTransaction` account holding it; it does not run the program. No devnet run has
  confirmed this end to end yet.

### `approval-attestation.ts`

Each member signs, with ML-DSA-65:

```
"keymesh/squads-v4/approval" ‖ version (1 byte) ‖ multisig PDA (32) ‖ tx index (u64 LE) ‖ instruction hash (32)
```

`approveWithAttestation` reads the instruction hash from chain, refuses if it differs from
the hash the member was shown, sends the on-chain approval, then signs the attestation.
`verifyApprovalQuorum` counts a record only if its member is an on-chain voter, the member
is in the local registry with an ML-DSA key, and the signature verifies with that key. The
key a record carries is ignored.

These attestations do not move funds. They are evidence: years later, an approval can be
proven with a post-quantum signature even if Ed25519 is broken by then.

### `state-sync.ts`

The treasury state is shared as an AES-256-GCM blob in an SPL Record account derived from the
sync account (`record-transport.ts`), signed with the publisher's ML-DSA-65 key. The blob is
written in chunks of 900 bytes, its 40-byte head (length, SHA-256) last; a reader that sees a
half-written record ignores it. Until 06.12.2026 the blob went into a Memo transaction, which
could never be sent: one blob is several times larger than a whole transaction (1232 bytes),
the ML-DSA signature alone is 3309 bytes. The unit tests mocked the connection and never
serialized a transaction; a test now does.

Measured on devnet on 06.12.2026 (`packages/sdk/scripts/devnet-sync-record.ts`): a state with
3 members and 5 proposals with 2 ML-DSA approvals each is a 270 534-byte blob. Publishing it
took 329 transactions and 0.697 SOL rent for the record; a second instance read it back and
verified it, and an overwrite in place verified too. The run cost 0.00195 SOL in fees, the rent
came back when the record was closed. On the public devnet RPC the first publish took 16
minutes because of rate limits. The size is the open problem: every approval carries a
3309-byte signature and its 1952-byte key, both hex-encoded.

A remote blob is adopted only if:

1. its signer key belongs to a member of the locally trusted state;
2. the decrypted state passes a schema check and its timestamp matches the signed one;
3. a change of wallet, members, threshold or syncKey carries ML-DSA config attestations
   (`configDigest`, `signConfig`, domain `keymesh/treasury-config/v2`) from at least
   `threshold` members of the trusted state. Exception: a state that only fills EMPTY key
   slots, each backed by a valid key card in `keyCards`, needs no attestations
   (`member-keys.ts`, `keySlotFills`). It is still published by a trusted member.

The cursor advances only after these checks, so a bad blob with a far-future timestamp
cannot block later updates. Known gap: the syncKey is not rotated when a member is removed.
Members carry an ML-KEM key (`kemPublicKey`) to deliver a new one; the sealing is not built yet.

### `member-keys.ts`

Key cards: an invitee binds its ML-DSA and ML-KEM public keys to its Solana address with an
Ed25519 wallet signature and an ML-DSA proof of possession over
`keymesh/member-keys/v1 | address | ML-DSA key | ML-KEM key | issuedAt`. `applyKeyCard` fills
only empty slots; a key that is set changes only by M-of-N. The ML-KEM key has no proof of
possession (a KEM key cannot sign); a wrong one only locks out its owner.

### `solana-client.ts`

`SolanaChainAdapter`: balances, plain transfers, broadcast. Not used for treasury payments,
which go through the multisig.

### `treasury.ts`

`TreasuryState` with the wallet descriptor (multisig address, vault PDA, program id, sync
account), members, threshold, epoch, proposals and config attestations. Pure state
transitions (`addProposal`, `recordApproval`, `markSubmitted`, ...). A proposal's local
`ready` status is a hint only.

## Transaction flow

1. **Create.** The founder lists members and M. `createMultisig` sends one transaction,
   signed by the founder's wallet and the one-time `createKey`. The vault PDA becomes the
   treasury address.
2. **Fund.** Anyone sends SOL to the vault PDA (never to the multisig account itself; the
   Squads README warns funds sent there may not be recoverable).
3. **Propose.** A member with Initiate permission calls `proposeTransfer(to, lamports)`.
   The result carries the Squads transaction index and the instruction hash.
4. **Approve.** Each member checks the hash, then `approveWithAttestation`: on-chain
   Ed25519 approval plus a stored ML-DSA-65 attestation. The proposal turns `Approved` on
   chain once the number of approvals reaches the threshold
   ([`proposal_vote.rs` L96](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/instructions/proposal_vote.rs#L96),
   [`proposal.rs` L56-61](https://github.com/Squads-Protocol/v4/blob/3a39735d0c56249bf2ce4b16b3229d7be87ad55f/programs/squads_multisig_program/src/state/proposal.rs#L56-L61)).
5. **Execute.** Any member with Execute permission calls `execute(index)`. The program signs
   for the vault PDA and runs the transfer.

## Migration path to post-quantum signatures on chain

Today every on-chain authorisation is Ed25519. When Solana supports a post-quantum signature
scheme, two different things can happen to the address:

- **The vault PDA can stay.** A PDA has no private key; it is derived from the multisig
  address and the program id. If Squads (or a successor program at the same program id)
  accepts PQ member keys, members could be swapped to PQ keys through ordinary
  `AddMember` / `RemoveMember` config transactions and the vault address would not change.
  Whether that becomes possible depends on Solana and on Squads, not on this project.
- **A plain Ed25519 address cannot stay.** An address that is an Ed25519 public key is bound
  to that key. Moving to a PQ key means a new address; funds would have to be transferred
  and the new address published.

Moving the treasury to a different program or multisig also means a new vault PDA, because
the PDA's seeds include the multisig address and the program id.

On the client side, a new `TransactionSigner` / `SigningProvider` for the PQ scheme is the
swap; the `VersionedArtifact` and blob versions keep old records readable.

## Threat model (current scope)

In scope:

- A stolen member device: encrypted IndexedDB, the attacker must break AES-256-GCM or guess
  the passphrase. One member's wallet alone cannot move funds (M ≥ 2).
- Forged approvals: on chain, Squads checks each member's Ed25519 signature; off chain,
  attestations are verified against registry keys only.
- Substituting the transaction after approval: members attest to the instruction hash read
  from the stored vault transaction and refuse to approve if it differs from what they saw.
- A forged or replayed synced state: signer must be a trusted member; config changes need
  M-of-N config attestations; a bad blob cannot block the cursor.

Out of scope (today):

- M colluding or compromised members.
- A chain-level adversary breaking Ed25519 with a quantum computer: needs PQ signatures on
  Solana (see the migration path).
- A removed member reading later synced state (syncKey not rotated).
- Bugs in the Squads program itself; see the audit reports in the Squads repository.
- Traffic analysis of members' coordination.

## Stack

| Layer               | Choice                                   |
| ------------------- | ---------------------------------------- |
| Build               | Vite + React 18 + TypeScript             |
| Styling             | Tailwind CSS (custom dark theme)         |
| Post-quantum crypto | `@noble/post-quantum` (ML-KEM, ML-DSA)   |
| Hashing             | `@noble/hashes` (SHA-256, HKDF, HMAC)    |
| Symmetric           | WebCrypto AES-256-GCM                    |
| Storage             | IndexedDB (browser native)               |
| M-of-N custody      | Squads v4 via `@sqds/multisig` 2.1.4     |
| Chain               | `@solana/web3.js`, Solana wallet adapter |
