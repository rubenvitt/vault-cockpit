import '../web/static/dokumente-crypto.js';

/**
 * Node-Zugang zum isomorphen Krypto-Modul der Dokumente (VCP-154). Der Code
 * steht genau einmal in `src/web/static/dokumente-crypto.js` (auch für den
 * Browser); der Import setzt `globalThis.VcDokumente`.
 */
const api = globalThis.VcDokumente;

export const {
  generateKeyPair,
  encryptFor,
  decryptWith,
  wrapWithPrf,
  unwrapWithPrf,
  wrapWithRecovery,
  unwrapWithRecovery,
  opensWithPrf,
  opensWithRecovery,
  newRecoveryCode,
  normalizeRecoveryCode,
  toB64url,
  fromB64url,
  RECOVERY_ITERATIONS,
} = api;
