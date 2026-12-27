const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.SALON_DATA_DIR || path.join(ROOT_DIR, 'data');

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  HOST: process.env.HOST || '127.0.0.1',
  TIMEZONE: 'Africa/Cairo',
  IS_PRODUCTION: process.env.NODE_ENV === 'production',
  TRUST_PROXY: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  COOKIE_SECURE: process.env.COOKIE_SECURE || 'auto',
  ROOT_DIR,
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),
  LOGIC_DIR: path.join(__dirname, 'logic'),
  DATA_DIR,
  DB_PATH: process.env.SALON_DB_PATH || path.join(DATA_DIR, 'salon.db'),
  UPLOADS_DIR: process.env.SALON_UPLOADS_DIR || path.join(DATA_DIR, 'uploads'),
  BACKUPS_DIR: process.env.SALON_BACKUPS_DIR || path.join(DATA_DIR, 'backups'),
  SESSION_COOKIE: 'salon_sid',
  SESSION_TTL_DAYS: 14,
  DATABASE_URL: process.env.DATABASE_URL || '',
  DATABASE_CA: process.env.DATABASE_CA || '',
  DB_SCHEMA: process.env.DB_SCHEMA || 'salon',
  DB_SCHEMA_PER_PATH: process.env.DB_SCHEMA_PER_PATH === '1',
  MAX_UPLOAD_BYTES: 2 * 1024 * 1024,
};
