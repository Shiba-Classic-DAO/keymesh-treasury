/* eslint-disable no-console */
// Smoke-test the PQ crypto layer outside the browser.
// Run with: npx tsx smoketest-node.ts

import { ml_kem768 } from '@noble/post-quantum/ml-kem';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa';
import { randomBytes } from '@noble/hashes/utils';

console.log('▶ ML-KEM-768');
const kemSeed = randomBytes(64);
const kem = ml_kem768.keygen(kemSeed);
console.log('  pubkey:', kem.publicKey.length, 'B');
console.log('  seckey:', kem.secretKey.length, 'B');
const { cipherText, sharedSecret } = ml_kem768.encapsulate(kem.publicKey);
console.log('  ct:', cipherText.length, 'B');
console.log('  ss:', sharedSecret.length, 'B');
const decap = ml_kem768.decapsulate(cipherText, kem.secretKey);
console.log(
  '  decap matches:',
  Buffer.from(decap).toString('hex') === Buffer.from(sharedSecret).toString('hex') ? '✓' : '✗',
);

console.log('\n▶ ML-DSA-65');
const dsaSeed = randomBytes(32);
const dsa = ml_dsa65.keygen(dsaSeed);
console.log('  pubkey:', dsa.publicKey.length, 'B');
console.log('  seckey:', dsa.secretKey.length, 'B');
const msg = new TextEncoder().encode('approval record at epoch 0');
const sig = ml_dsa65.sign(dsa.secretKey, msg);
console.log('  sig:', sig.length, 'B');
console.log('  verify:', ml_dsa65.verify(dsa.publicKey, msg, sig) ? '✓' : '✗');

// tamper test
const tampered = new Uint8Array(sig);
tampered[0] ^= 0xff;
console.log(
  '  tamper rejected:',
  !ml_dsa65.verify(dsa.publicKey, msg, tampered) ? '✓' : '✗ (CRYPTO BROKEN)',
);

console.log('\n▶ Sizes summary');
console.log(
  `  ML-KEM-768   pub=${kem.publicKey.length}B  sec=${kem.secretKey.length}B  ct=${cipherText.length}B`,
);
console.log(
  `  ML-DSA-65    pub=${dsa.publicKey.length}B  sec=${dsa.secretKey.length}B  sig=${sig.length}B`,
);
console.log('\n  → Recovery share via ML-KEM envelope: ~1.1 KB');
console.log('  → Off-chain attestation via ML-DSA-65: ~3.3 KB signature');
console.log('  → AES-256-GCM key: 32 B (carrier of bulk encryption)');
