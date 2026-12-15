// SPDX-License-Identifier: MIT
export { generateKeyPair, exportPublicKeyJWK, importPublicKeyJWK, deriveSharedKey } from './keys';
export { encryptMessage } from './encrypt';
export { decryptMessage } from './decrypt';
export { saveKeyPair, loadKeyPair, clearKeyPair } from './store';
export { exportKeyBackup, importKeyBackup, BackupError, MIN_PASSPHRASE } from './backup';
export { keySetup } from './setup';
export type { KeySetup } from './setup';
