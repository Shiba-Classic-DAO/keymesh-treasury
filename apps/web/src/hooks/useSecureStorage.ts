import { useState, useCallback, useEffect } from 'react';
import {
  SecureStorage,
  deriveRootKeyFromPassphrase,
  newSalt,
  toHex,
  fromHex,
} from '@keymesh/sdk';

const SALT_KEY = 'keymesh-salt';

let cachedStorage: SecureStorage | null = null;
const subscribers = new Set<(s: SecureStorage | null) => void>();

function notifySubscribers(storage: SecureStorage | null) {
  subscribers.forEach((cb) => cb(storage));
}

function hasVault(): boolean {
  if (typeof localStorage === 'undefined') return false;
  return !!localStorage.getItem(SALT_KEY);
}

export function useSecureStorage() {
  const [storage, setStorage] = useState<SecureStorage | null>(cachedStorage);
  const [isReady, setIsReady] = useState(!!cachedStorage);

  useEffect(() => {
    subscribers.add(setStorage);
    return () => {
      subscribers.delete(setStorage);
    };
  }, []);

  const init = useCallback(async (passphrase: string) => {
    if (cachedStorage) return cachedStorage;
    const salt = newSalt();
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SALT_KEY, toHex(salt));
    }
    const rootKey = await deriveRootKeyFromPassphrase(passphrase, salt);
    const instance = new SecureStorage(rootKey);
    cachedStorage = instance;
    notifySubscribers(instance);
    setStorage(instance);
    setIsReady(true);
    return instance;
  }, []);

  const unlock = useCallback(async (passphrase: string) => {
    if (cachedStorage) return cachedStorage;
    const saltHex =
      typeof localStorage !== 'undefined' ? localStorage.getItem(SALT_KEY) : null;
    if (!saltHex) throw new Error('No vault found — set passphrase first');
    const salt = fromHex(saltHex);
    const rootKey = await deriveRootKeyFromPassphrase(passphrase, salt);
    const instance = new SecureStorage(rootKey);
    cachedStorage = instance;
    notifySubscribers(instance);
    setStorage(instance);
    setIsReady(true);
    return instance;
  }, []);

  return { storage, isReady, hasVault: hasVault(), init, unlock };
}
