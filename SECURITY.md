# Security policy

keymesh-treasury is a proof of concept. It is not audited and must not be used for real funds.
We still want to hear about every weakness, because the design is meant to be reused.

## Reporting a vulnerability

Please report privately through GitHub:
**Security → Report a vulnerability** on
[this repository](https://github.com/Shiba-Classic-DAO/keymesh-treasury/security/advisories/new).

Do not open a public issue for a vulnerability.

Useful to include:

- the affected file and function,
- what an attacker needs (a member key, the wallet key, network position, …),
- what they gain,
- a test or script that shows it, if you have one.

We aim to answer within seven days. Fixes are published together with an advisory that credits
the reporter, unless you prefer to stay anonymous.

## Scope

In scope: the post-quantum crypto layer, approval attestations, state-sync trust rules, the
record transport, key cards, recovery shares, and the Squads adapter.

Out of scope: the Squads v4 program itself (report to
[Squads](https://github.com/Squads-Protocol/v4)), Solana, wallets, and third-party RPC
providers.
