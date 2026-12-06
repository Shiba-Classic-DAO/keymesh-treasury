import { describe, it, expect } from 'vitest';
import {
  createInitialTreasuryState,
  addMember,
  removeMember,
  addProposal,
  recordApproval,
  markSubmitted,
} from './treasury';
import type { TreasuryWalletDescriptor, TransactionProposal, ApprovalRecord } from './lit-client';
import type { Member } from './treasury';

const dummyWallet: TreasuryWalletDescriptor = {
  pkpEthAddress: '0x123',
  pkpTokenId: '1',
  pkpPublicKey: 'pkp-pub',
  wrappedKeyId: 'wk-1',
  solanaAddress: 'So11111111111111111111111111111111111111112',
  network: 'datil-test',
  createdAt: Date.now(),
  syncAccountPubkey: 'AC5iW7y9smtbaJehReMYHHiAhhzjp57PDKxqDu39Srt3',
  syncAccountSecretKey:
    'avfPBZQVJoW7ZydimkUyAP587DX8MpWyXTpA2yrcQcpkJnxnLLDJek87jyrpmsE3GWUVDhFedeGaJK1STsjpqYX',
};

const founder: Member = {
  solanaPubkey: 'founder-pubkey',
  label: 'Founder',
  joinedAt: Date.now(),
};

function makeProposal(threshold = 2, totalMembers = 3): TransactionProposal {
  return {
    proposalId: 'prop-1',
    treasuryAddress: dummyWallet.solanaAddress,
    unsignedTxBase64: 'dGVzdA==',
    description: 'Test proposal',
    threshold,
    totalMembers,
    proposedBy: founder.solanaPubkey,
    proposedAt: Date.now(),
    expiresAt: Date.now() + 86_400_000,
  };
}

function makeApproval(memberPubkey: string): ApprovalRecord {
  return {
    memberPubkey,
    signature: 'sig',
    signedAt: Date.now(),
  };
}

describe('createInitialTreasuryState', () => {
  it('creates state with single founder member', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    expect(state.members).toHaveLength(1);
    expect(state.members[0].solanaPubkey).toBe('founder-pubkey');
    expect(state.threshold).toBe(2);
    expect(state.epoch).toBe(0);
  });
});

describe('addMember', () => {
  it('adds a new member and increments epoch', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const next = addMember(state, {
      solanaPubkey: 'new-pubkey',
      label: 'New',
      joinedAt: Date.now(),
    });
    expect(next.members).toHaveLength(2);
    expect(next.epoch).toBe(1);
  });

  it('throws if member already exists', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    expect(() => addMember(state, { ...founder, label: 'Clone' })).toThrow('member already exists');
  });
});

describe('removeMember', () => {
  it('removes a member and increments epoch', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const withNew = addMember(state, { solanaPubkey: 'new', label: 'New', joinedAt: Date.now() });
    const removed = removeMember(withNew, 'new');
    expect(removed.members).toHaveLength(1);
    expect(removed.epoch).toBe(2);
  });
});

describe('addProposal', () => {
  it('adds a new proposal with pending status', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const proposal = makeProposal();
    const next = addProposal(state, proposal);
    expect(Object.keys(next.proposals)).toHaveLength(1);
    expect(next.proposals[proposal.proposalId].status).toBe('pending');
    expect(next.proposals[proposal.proposalId].approvals).toHaveLength(0);
  });

  it('throws if proposal already exists', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const proposal = makeProposal();
    const withProposal = addProposal(state, proposal);
    expect(() => addProposal(withProposal, proposal)).toThrow('already exists');
  });
});

describe('recordApproval', () => {
  it('adds approval and keeps status pending below threshold', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const proposal = makeProposal();
    const withProposal = {
      ...state,
      proposals: {
        [proposal.proposalId]: {
          proposal,
          approvals: [],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    const next = recordApproval(withProposal, proposal.proposalId, makeApproval('a'));
    expect(next.proposals[proposal.proposalId].approvals).toHaveLength(1);
    expect(next.proposals[proposal.proposalId].status).toBe('pending');
  });

  it('flips status to ready when threshold reached', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const proposal = makeProposal(2, 3);
    const withProposal = {
      ...state,
      proposals: {
        [proposal.proposalId]: {
          proposal,
          approvals: [],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    const afterFirst = recordApproval(withProposal, proposal.proposalId, makeApproval('a'));
    const afterSecond = recordApproval(afterFirst, proposal.proposalId, makeApproval('b'));
    expect(afterSecond.proposals[proposal.proposalId].status).toBe('ready');
  });

  it('dedupes approvals by memberPubkey', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 3);
    const proposal = makeProposal(3, 3);
    const withProposal = {
      ...state,
      proposals: {
        [proposal.proposalId]: {
          proposal,
          approvals: [makeApproval('a')],
          status: 'pending' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    const next = recordApproval(withProposal, proposal.proposalId, {
      ...makeApproval('a'),
      signature: 'new-sig',
    });
    expect(next.proposals[proposal.proposalId].approvals).toHaveLength(1);
    expect(next.proposals[proposal.proposalId].approvals[0].signature).toBe('new-sig');
  });
});

describe('markSubmitted', () => {
  it('marks proposal as submitted and stores signature', () => {
    const state = createInitialTreasuryState(dummyWallet, founder, 2);
    const proposal = makeProposal();
    const withProposal = {
      ...state,
      proposals: {
        [proposal.proposalId]: {
          proposal,
          approvals: [],
          status: 'ready' as const,
          lastUpdated: Date.now(),
        },
      },
    };

    const next = markSubmitted(withProposal, proposal.proposalId, 'tx-sig-123');
    expect(next.proposals[proposal.proposalId].status).toBe('submitted');
    expect(next.proposals[proposal.proposalId].signature).toBe('tx-sig-123');
  });
});
