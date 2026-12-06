import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import type { TreasuryWalletDescriptor } from '../treasury';
import { SQUADS_V4_PROGRAM_ID } from '../squads-adapter';

/** A wallet descriptor with throwaway keys generated at runtime. */
export function makeWalletDescriptor(): TreasuryWalletDescriptor {
  const sync = Keypair.generate();
  return {
    multisigAddress: Keypair.generate().publicKey.toBase58(),
    createKey: Keypair.generate().publicKey.toBase58(),
    vaultIndex: 0,
    solanaAddress: Keypair.generate().publicKey.toBase58(),
    programId: SQUADS_V4_PROGRAM_ID,
    network: 'solana-devnet',
    createdAt: Date.now(),
    syncAccountPubkey: sync.publicKey.toBase58(),
    syncAccountSecretKey: bs58.encode(sync.secretKey),
  };
}
