import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signSolanaTxViaLit, disconnectLit } from './lit-client';
import type { TreasuryWalletDescriptor, TransactionProposal, ApprovalRecord } from './lit-client';

const descriptor: TreasuryWalletDescriptor = {
  pkpEthAddress: '0x1234',
  pkpTokenId: 'token-1',
  pkpPublicKey: '0xabcd',
  wrappedKeyId: 'wrap-key-1',
  solanaAddress: 'solana123',
  network: 'datil-test',
  createdAt: Date.now(),
  syncAccountPubkey: 'AC5iW7y9smtbaJehReMYHHiAhhzjp57PDKxqDu39Srt3',
  syncAccountSecretKey:
    'avfPBZQVJoW7ZydimkUyAP587DX8MpWyXTpA2yrcQcpkJnxnLLDJek87jyrpmsE3GWUVDhFedeGaJK1STsjpqYX',
};

const proposal: TransactionProposal = {
  proposalId: 'prop-1',
  treasuryAddress: 'solana123',
  unsignedTxBase64: 'dGVzdA==',
  description: 'Test proposal',
  threshold: 1,
  totalMembers: 1,
  proposedBy: 'founder',
  proposedAt: Date.now(),
  expiresAt: Date.now() + 86_400_000,
};

const approvals: ApprovalRecord[] = [
  { memberPubkey: 'founder', signature: 'sig', signedAt: Date.now() },
];

describe('signSolanaTxViaLit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    disconnectLit();
  });

  it('returns a mock signature without calling real Lit SDK', async () => {
    const result = await signSolanaTxViaLit(descriptor, {}, proposal, approvals);
    expect(result.signature).toMatch(/^mock-lit-sig-/);
    expect(result.signedTxBase64).toBeTruthy();
  });
});
