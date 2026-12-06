import '@testing-library/jest-dom/vitest';

// Polyfill WebCrypto for jsdom / Node test environment
declare const globalThis: { crypto: Crypto };
if (!globalThis.crypto || !globalThis.crypto.subtle) {
  const { webcrypto } = await import('node:crypto');
  globalThis.crypto = webcrypto as Crypto;
}
