# Contributing to keymesh-treasury

Thanks for taking a look. This is a proof of concept for a DAO treasury on Solana: Squads v4
for M-of-N custody, plus a post-quantum client layer. It is not audited and must not hold real
funds. Contributions that make it safer, smaller or easier to understand are welcome.

## Before you start

- Read [`ARCHITECTURE.md`](./ARCHITECTURE.md). It names the trust rules the code relies on.
- Look at the [open issues](https://github.com/Shiba-Classic-DAO/keymesh-treasury/issues).
  Issues labelled `good first issue` are small and self-contained.
- For anything larger than a bug fix, open or comment on an issue first, so the design can be
  agreed before you write code.
- **Security problems are not reported in issues.** See [`SECURITY.md`](./SECURITY.md).

## Setup

Node 22 and npm. The repository is an npm workspace (`apps/web`, `packages/sdk`).

```bash
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
```

CI runs exactly these steps, plus `npm run secrets:scan` and `npm run build`, on every pull request.

The scripts in `packages/sdk/scripts/` talk to Solana devnet. They are never part of `npm test`
and are run by hand.

## Pull requests

- One topic per pull request. Branch names: `feat/…`, `fix/…`, `docs/…`, `chore/…`, `ci/…`.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat(sdk): …`, `fix(web): …`). A commit hook checks this.
- Add or change tests with the code. A test should fail without your change.
- Any change to a trust rule, a key format or the state format needs a note in
  `ARCHITECTURE.md` in the same pull request.
- Changes to cryptographic dependencies (`@noble/*`) need a test that data written with the
  old version still verifies or decrypts with the new one.

## Licence

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](./LICENSE), like the rest of the project.
