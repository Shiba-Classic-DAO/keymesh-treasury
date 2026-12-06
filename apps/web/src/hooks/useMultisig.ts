import { useMemo } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { createSquadsProvider, type MultisigProvider } from '@keymesh/sdk';

/**
 * The treasury's M-of-N provider for the connected wallet. Screens only see
 * the MultisigProvider interface; Squads stays behind the SDK.
 *
 * Returns null until a wallet that can sign transactions is connected.
 */
export function useMultisig(multisigAddress?: string): MultisigProvider | null {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();

  return useMemo(() => {
    if (!publicKey || !signTransaction) return null;
    const address = publicKey.toBase58();
    return createSquadsProvider({
      connection,
      chainId: 'solana-devnet',
      multisigAddress,
      signer: {
        address: () => address,
        signTransaction: (tx) => signTransaction(tx),
      },
    });
  }, [connection, publicKey, signTransaction, multisigAddress]);
}
