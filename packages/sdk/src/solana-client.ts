/**
 * Solana RPC client for the treasury app.
 *
 * Responsibilities:
 *   - Read balances and account info
 *   - Build unsigned transfer transactions (the signing happens inside Lit's TEE)
 *   - Broadcast signed transactions
 *
 * The signing itself never lives here — we receive a signed transaction from
 * Lit's signSolanaTxViaLit() and submit it. The treasury's private key never
 * exists in the browser.
 */

import {
  Connection,
  PublicKey,
  Transaction,
  SystemProgram,
  LAMPORTS_PER_SOL,
  VersionedTransaction,
} from '@solana/web3.js';
import type { ChainAdapter, ChainId } from './abstractions';

const RPC_URLS: Record<ChainId, string> = {
  'solana-devnet': 'https://api.devnet.solana.com',
  'solana-mainnet': 'https://api.mainnet-beta.solana.com',
  'ethereum-sepolia': '', // not used here
  'ethereum-mainnet': '',
};

export class SolanaChainAdapter implements ChainAdapter {
  private readonly conn: Connection;
  constructor(
    private readonly _chainId: 'solana-devnet' | 'solana-mainnet',
    private readonly treasuryAddress: string,
  ) {
    this.conn = new Connection(RPC_URLS[_chainId], 'confirmed');
  }

  chainId(): ChainId {
    return this._chainId;
  }

  address(): string {
    return this.treasuryAddress;
  }

  async balance(address: string): Promise<bigint> {
    const lamports = await this.conn.getBalance(new PublicKey(address));
    return BigInt(lamports);
  }

  /**
   * Build a SystemProgram.transfer transaction with the treasury as fee payer.
   * Returns the serialized message bytes ready to be signed inside Lit's TEE.
   */
  async buildTransfer(to: string, amountLamports: bigint): Promise<Uint8Array> {
    const fromPub = new PublicKey(this.treasuryAddress);
    const toPub = new PublicKey(to);
    const { blockhash } = await this.conn.getLatestBlockhash();

    const tx = new Transaction({
      recentBlockhash: blockhash,
      feePayer: fromPub,
    }).add(
      SystemProgram.transfer({
        fromPubkey: fromPub,
        toPubkey: toPub,
        lamports: Number(amountLamports),
      }),
    );

    // serialize unsigned for handing to Lit
    return tx.serializeMessage();
  }

  /**
   * Submit a fully-signed serialized transaction. The signature is produced
   * inside Lit's TEE via the Wrapped Keys signing flow.
   */
  async submit(signedTxBytes: Uint8Array): Promise<string> {
    const signature = await this.conn.sendRawTransaction(signedTxBytes, {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
    return signature;
  }

  /**
   * Optional: convenience for VersionedTransaction submit (post-2023 tx format).
   */
  async submitVersioned(signedTx: VersionedTransaction): Promise<string> {
    return this.conn.sendRawTransaction(signedTx.serialize(), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
  }

  async confirm(signature: string): Promise<boolean> {
    const res = await this.conn.confirmTransaction(signature, 'confirmed');
    return res.value.err === null;
  }
}

export function lamportsToSol(lamports: bigint): number {
  return Number(lamports) / LAMPORTS_PER_SOL;
}

export function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}
