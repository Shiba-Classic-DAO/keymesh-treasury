import { useState, useCallback, useEffect } from 'react';
import { SecureStorage, generateMlDsaKeypair, toHex, fromHex } from '@keymesh/sdk';
import type { Member } from '@keymesh/sdk';

const STORAGE_DOMAIN = 'member';
const STORAGE_KEY = 'identity';

export interface MemberIdentity extends Member {
  pqSecretKey: string; // hex
}

export function useMemberIdentity(storage: SecureStorage | null) {
  const [identity, setIdentity] = useState<MemberIdentity | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async () => {
    if (!storage) {
      setIdentity(null);
      setIsLoading(false);
      return;
    }
    const found = await storage.get<MemberIdentity>(STORAGE_DOMAIN, STORAGE_KEY);
    setIdentity(found ?? null);
    setIsLoading(false);
  }, [storage]);

  useEffect(() => {
    load();
  }, [load]);

  const createIdentity = useCallback(
    async (solanaPubkey: string, label: string) => {
      if (!storage) throw new Error('Storage not initialized');
      const kp = generateMlDsaKeypair();
      const member: MemberIdentity = {
        solanaPubkey,
        label,
        pqPublicKey: toHex(kp.publicKey),
        pqSecretKey: toHex(kp.secretKey),
        joinedAt: Date.now(),
      };
      await storage.put(STORAGE_DOMAIN, STORAGE_KEY, member);
      setIdentity(member);
      return member;
    },
    [storage],
  );

  const resetIdentity = useCallback(async () => {
    if (!storage) throw new Error('Storage not initialized');
    await storage.delete(STORAGE_DOMAIN, STORAGE_KEY);
    setIdentity(null);
  }, [storage]);

  return { identity, isLoading, createIdentity, resetIdentity, refresh: load };
}
