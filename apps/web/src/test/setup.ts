import '@testing-library/jest-dom/vitest';

// Polyfill WebCrypto for jsdom / Node test environment
const g = globalThis as unknown as { crypto?: Crypto };
if (!g.crypto || !g.crypto.subtle) {
  const { webcrypto } = await import('node:crypto');
  g.crypto = webcrypto as Crypto;
}
