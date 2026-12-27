const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync, backup: sqliteBackup } = require('node:sqlite');
const validation = require('./logic/validation');

const SAFE_UPLOAD_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const SAFE_BACKUP_NAME_RE = /^salon-backup-[A-Za-z0-9_.-]+\.zip$/;
const REQUIRED_TABLES = ['settings', 'barbers', 'services', 'users', 'appointments'];

function toDosTimeDate(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const mins = date.getMinutes();
  const secs = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((mins & 0x3f) << 5) | (secs & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = zlib.deflateRawSync(rawData);
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const crc = zlib.crc32(rawData) >>> 0;
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime || new Date());

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(rawData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(rawData.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localChunks.push(local, payload);
    centralChunks.push(central);
    offset += local.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function readZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('BACKUP_INVALID');
  }
  const minStart = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('BACKUP_INVALID');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset + centralSize > eocdOffset) throw new Error('BACKUP_INVALID');

  const out = new Map();
  let ptr = centralOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > centralOffset + centralSize || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('BACKUP_INVALID');
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const crcExpected = buffer.readUInt32LE(ptr + 16);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const uncompSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);

    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!name || name.includes('..') || name.startsWith('/') || name.includes('\\') || name.includes('\0')) {
      throw new Error('BACKUP_INVALID');
    }
    if (localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('BACKUP_INVALID');
    }
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > centralOffset) throw new Error('BACKUP_INVALID');

    const slice = buffer.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(slice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(slice);
    } else {
      throw new Error('BACKUP_INVALID');
    }
    if (data.length !== uncompSize || (zlib.crc32(data) >>> 0) !== crcExpected) {
      throw new Error('BACKUP_INVALID');
    }
    out.set(name, data);
  }
  return out;
}

async function createBackupZipBuffer({ sqlite, uploadsDir, salonName = '' }) {
  if (!(sqlite instanceof DatabaseSync)) throw new Error('BACKUP_UNAVAILABLE');
  const tempSnap = path.join(os.tmpdir(), `salon-snap-${crypto.randomBytes(8).toString('hex')}.db`);
  try {
    await sqliteBackup(sqlite, tempSnap);
    const dbBuffer = fs.readFileSync(tempSnap);

    const uploadEntries = [];
    if (uploadsDir && fs.existsSync(uploadsDir)) {
      const files = fs.readdirSync(uploadsDir).filter((f) => SAFE_UPLOAD_NAME_RE.test(f)).sort();
      for (const fname of files) {
        const fp = path.join(uploadsDir, fname);
        if (fs.statSync(fp).isFile()) {
          uploadEntries.push({
            name: `uploads/${fname}`,
            data: fs.readFileSync(fp),
          });
        }
      }
    }

    const manifest = {
      app: 'salon-almoallem',
      version: 5,
      salonName,
      createdAt: new Date().toISOString(),
      dbBytes: dbBuffer.length,
      uploadsCount: uploadEntries.length,
    };

    const entries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
      { name: 'salon.db', data: dbBuffer },
      ...uploadEntries,
    ];
    return { zipBuffer: buildZip(entries), manifest };
  } finally {
    try {
      if (fs.existsSync(tempSnap)) fs.unlinkSync(tempSnap);
    } catch {}
  }
}

function validateBackupZip(zipBuffer) {
  let entries;
  try {
    entries = readZip(zipBuffer);
  } catch {
    return validation.fail('BACKUP_INVALID');
  }

  const dbBuffer = entries.get('salon.db');
  if (!dbBuffer || dbBuffer.length < 100 || dbBuffer.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') {
    return validation.fail('BACKUP_INVALID');
  }

  const tempCheckPath = path.join(os.tmpdir(), `salon-check-${crypto.randomBytes(8).toString('hex')}.db`);
  let checkDb = null;
  try {
    fs.writeFileSync(tempCheckPath, dbBuffer);
    checkDb = new DatabaseSync(tempCheckPath, { readOnly: true });
    const integrity = checkDb.prepare('PRAGMA integrity_check').get();
    if (!integrity || integrity.integrity_check !== 'ok') {
      return validation.fail('BACKUP_INVALID');
    }
    const tableRows = checkDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const reqTable of REQUIRED_TABLES) {
      if (!tableRows.includes(reqTable)) return validation.fail('BACKUP_INVALID');
    }
  } catch {
    return validation.fail('BACKUP_INVALID');
  } finally {
    try { if (checkDb) checkDb.close(); } catch {}
    try { if (fs.existsSync(tempCheckPath)) fs.unlinkSync(tempCheckPath); } catch {}
  }

  const uploads = [];
  for (const [name, data] of entries.entries()) {
    if (!name.startsWith('uploads/')) continue;
    const base = name.slice('uploads/'.length);
    if (!SAFE_UPLOAD_NAME_RE.test(base)) continue;
    uploads.push({ filename: base, data });
  }

  let manifest = null;
  const manifestBuf = entries.get('manifest.json');
  if (manifestBuf) {
    try { manifest = JSON.parse(manifestBuf.toString('utf8')); } catch {}
  }

  return { ok: true, dbBuffer, uploads, manifest };
}

async function restoreBackupFromZipBuffer(zipBuffer, { dbPath, uploadsDir, closeCurrentDb, reopenDb }) {
  if (dbPath === ':memory:') return validation.fail('BACKUP_DISABLED');
  const validated = validateBackupZip(zipBuffer);
  if (!validated.ok) return validated;

  await closeCurrentDb();

  for (const suffix of ['', '-wal', '-shm']) {
    const target = `${dbPath}${suffix}`;
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.writeFileSync(dbPath, validated.dbBuffer);

  fs.mkdirSync(uploadsDir, { recursive: true });
  for (const existing of fs.readdirSync(uploadsDir)) {
    if (SAFE_UPLOAD_NAME_RE.test(existing)) {
      fs.unlinkSync(path.join(uploadsDir, existing));
    }
  }
  for (const u of validated.uploads) {
    fs.writeFileSync(path.join(uploadsDir, u.filename), u.data);
  }

  await reopenDb();
  return {
    ok: true,
    restoredUploads: validated.uploads.length,
    manifest: validated.manifest,
  };
}

function listBackups(backupsDir) {
  if (!backupsDir || !fs.existsSync(backupsDir)) return [];
  const files = fs.readdirSync(backupsDir)
    .filter((name) => SAFE_BACKUP_NAME_RE.test(name))
    .map((filename) => {
      const st = fs.statSync(path.join(backupsDir, filename));
      return {
        filename,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.filename.localeCompare(a.filename));
  return files;
}

function resolveBackupFile(backupsDir, filename) {
  if (!backupsDir || !SAFE_BACKUP_NAME_RE.test(filename || '')) return null;
  const fp = path.resolve(backupsDir, filename);
  if (!fp.startsWith(path.resolve(backupsDir) + path.sep) || !fs.existsSync(fp)) return null;
  return fp;
}

async function saveBackupToDisk({ sqlite, uploadsDir, backupsDir, dateKey, salonName = '', tag = 'manual', keepDaily = 14 }) {
  fs.mkdirSync(backupsDir, { recursive: true });
  const { zipBuffer, manifest } = await createBackupZipBuffer({ sqlite, uploadsDir, salonName });
  const stamp = tag === 'daily'
    ? dateKey
    : `${dateKey}-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`;
  const filename = `salon-backup-${stamp}-${tag}.zip`;
  const target = path.join(backupsDir, filename);
  fs.writeFileSync(target, zipBuffer);

  if (tag === 'daily' && keepDaily > 0) {
    const dailyFiles = fs.readdirSync(backupsDir)
      .filter((f) => /^salon-backup-.*-daily\.zip$/.test(f))
      .sort();
    while (dailyFiles.length > keepDaily) {
      const oldest = dailyFiles.shift();
      try { fs.unlinkSync(path.join(backupsDir, oldest)); } catch {}
    }
  }

  return {
    ok: true,
    backup: {
      filename,
      sizeBytes: zipBuffer.length,
      createdAt: manifest.createdAt,
    },
    manifest,
  };
}

module.exports = {
  buildZip,
  readZip,
  createBackupZipBuffer,
  validateBackupZip,
  restoreBackupFromZipBuffer,
  listBackups,
  resolveBackupFile,
  saveBackupToDisk,
};
