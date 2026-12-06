/**
 * PQ-hardened secure storage for the treasury app.
 *
 * Local persistent data (member registry, pending approvals, encrypted recovery
 * material, app preferences) lives in IndexedDB, encrypted with AES-256-GCM.
 *
 * The encryption key tree:
 *
 *   root key (32 bytes)                ← derived from user-provided passphrase
 *                                        OR from a ML-KEM-wrapped recovery key
 *     └── HKDF("storage:metadata")     ← treasury metadata cipher key
 *     └── HKDF("storage:approvals")    ← approval queue cipher key
 *     └── HKDF("storage:recovery")     ← recovery share cipher key
 *
 * Why this matters: an attacker who steals the IndexedDB contents needs to
 * break AES-256-GCM to read the data. Even under quantum cryptanalysis (Grover),
 * effective security stays at 128-bit symmetric, which is well beyond reach.
 */

import { aesGcmEncrypt, aesGcmDecrypt, deriveKey, randomBytes, toHex, fromHex } from './pq-crypto';

const DB_NAME = 'keymesh-treasury';
const DB_VERSION = 1;
const STORE = 'kv';

interface StoredRecord {
  iv: string;
  ciphertext: string;
  v: number;
}

const RECORD_VERSION = 1;

// ──────────────────────────────────────────────────────────────────────────────
// IndexedDB plumbing
// ──────────────────────────────────────────────────────────────────────────────

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDel(key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// SecureStorage facade
// ──────────────────────────────────────────────────────────────────────────────

export class SecureStorage {
  /**
   * @param rootKey 32-byte master key from which per-domain keys are derived.
   *                Typically created by deriving from a user passphrase
   *                (Argon2id recommended for production; HKDF-SHA-256 is the
   *                placeholder here) or unwrapping a ML-KEM-protected backup.
   */
  constructor(private readonly rootKey: Uint8Array) {
    if (rootKey.length !== 32) throw new Error('rootKey must be 32 bytes');
  }

  /** Derive a domain-specific AES key. */
  private domainKey(domain: string): Uint8Array {
    return deriveKey(this.rootKey, {
      info: `keymesh-treasury/v1/storage:${domain}`,
      length: 32,
    });
  }

  async put(domain: string, key: string, value: unknown): Promise<void> {
    const k = this.domainKey(domain);
    const plaintext = new TextEncoder().encode(JSON.stringify(value));
    const aad = new TextEncoder().encode(`${domain}:${key}`);
    const { ciphertext, iv } = await aesGcmEncrypt(k, plaintext, aad);
    const record: StoredRecord = {
      iv: toHex(iv),
      ciphertext: toHex(ciphertext),
      v: RECORD_VERSION,
    };
    await dbPut(`${domain}:${key}`, record);
  }

  async get<T>(domain: string, key: string): Promise<T | undefined> {
    const record = await dbGet<StoredRecord>(`${domain}:${key}`);
    if (!record) return undefined;
    if (record.v !== RECORD_VERSION) {
      throw new Error(`unsupported record version ${record.v}`);
    }
    const k = this.domainKey(domain);
    const aad = new TextEncoder().encode(`${domain}:${key}`);
    const plaintext = await aesGcmDecrypt(k, fromHex(record.ciphertext), fromHex(record.iv), aad);
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  }

  async delete(domain: string, key: string): Promise<void> {
    await dbDel(`${domain}:${key}`);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// passphrase → root key derivation (POC placeholder; use Argon2id in prod)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Derive a 32-byte root key from a user passphrase.
 *
 * POC placeholder using HKDF over SHA-256 with a stretch via repeated hashing.
 * Production MUST replace with Argon2id (or scrypt as a fallback). See
 * RFC 9106 for Argon2 parameter guidance.
 */
export async function deriveRootKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
): Promise<Uint8Array> {
  const enc = new TextEncoder().encode(passphrase);
  // Cheap stretch — replace with Argon2id in production. The stretch here just
  // raises the bar minimally above a single HKDF call.
  let acc = enc;
  for (let i = 0; i < 100_000; i++) {
    acc = new Uint8Array(
      await crypto.subtle.digest('SHA-256', concatBytes(acc, salt) as BufferSource),
    );
  }
  return deriveKey(acc, {
    salt,
    info: 'keymesh-treasury/v1/root-key',
    length: 32,
  });
}

export function newSalt(): Uint8Array {
  return randomBytes(16);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
