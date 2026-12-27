const crypto = require('node:crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(String(password), salt, keyBuf.length);
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function newSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function isValidUsername(username) {
  return /^[a-zA-Z0-9_.-]{3,32}$/.test(String(username || '').trim());
}

function isValidPassword(password) {
  return String(password || '').length >= 6 && String(password || '').length <= 128;
}

module.exports = {
  hashPassword,
  verifyPassword,
  newSessionToken,
  hashToken,
  isValidUsername,
  isValidPassword,
};
