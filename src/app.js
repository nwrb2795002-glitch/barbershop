const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const config = require('./config');
const { createDatabase } = require('./db');
const time = require('./logic/time');
const validation = require('./logic/validation');
const booking = require('./logic/booking');
const queue = require('./logic/queue');
const qr = require('./logic/qr');
const admin = require('./logic/admin');
const shop = require('./logic/shop');
const requests = require('./logic/requests');
const retention = require('./logic/retention');
const backup = require('./backup');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

const LEGACY_REDIRECTS = {
  '/booking.html': '/?page=booking',
  '/confirmation.html': '/?page=confirmation',
  '/my-bookings.html': '/?page=my-bookings',
  '/admin.html': '/?page=admin',
  '/barber.html': '/?page=barber',
  '/request.html': '/?page=request',
};

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('BAD_JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function readBinaryBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('PAYLOAD_TOO_LARGE'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function detectImageExtension(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return '.png';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  return null;
}

function saveBase64Image(dataUrl, uploadsDir) {
  if (!dataUrl) return { ok: true, photoPath: '' };
  const match = String(dataUrl).match(/^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return validation.fail('BAD_IMAGE');
  const buf = Buffer.from(match[1], 'base64');
  if (!buf.length || buf.length > config.MAX_UPLOAD_BYTES) return validation.fail('BAD_IMAGE');
  const ext = detectImageExtension(buf);
  if (!ext) return validation.fail('BAD_IMAGE');
  const filename = `${crypto.randomBytes(16).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buf);
  return { ok: true, photoPath: `/uploads/${filename}`, filePath: path.join(uploadsDir, filename) };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(filePath);
  stream.on('open', () => {
    res.writeHead(200, {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });
}

function safeResolve(baseDir, relativePath) {
  const resolved = path.resolve(baseDir, relativePath.replace(/^\/+/, ''));
  const normalizedBase = path.resolve(baseDir) + path.sep;
  if (resolved !== path.resolve(baseDir) && !resolved.startsWith(normalizedBase)) return null;
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) return null;
  return resolved;
}

function createApp(options = {}) {
  const dbPath = options.dbPath || config.DB_PATH;
  const uploadsDir = options.uploadsDir || config.UPLOADS_DIR;
  const backupsDir = options.backupsDir || config.BACKUPS_DIR;
  const publicDir = options.publicDir || config.PUBLIC_DIR;
  const logicDir = options.logicDir || config.LOGIC_DIR;
  const nowFn = options.now || (() => new Date());
  const isProduction = options.isProduction ?? config.IS_PRODUCTION;
  const trustProxy = options.trustProxy ?? config.TRUST_PROXY;
  const cookieSecureMode = options.cookieSecure ?? config.COOKIE_SECURE;

  let db = createDatabase(dbPath, uploadsDir, nowFn);
  const sseClients = new Set();

  async function extractBackupBuffer(req, { allowNamed = false } = {}) {
    const ctype = String(req.headers['content-type'] || '').toLowerCase();
    if (ctype.includes('application/json')) {
      const body = await readJsonBody(req, 48 * 1024 * 1024);
      if (allowNamed && body.filename) {
        const fp = backup.resolveBackupFile(backupsDir, body.filename);
        if (!fp) return null;
        return fs.readFileSync(fp);
      }
      if (body.archiveBase64) {
        return Buffer.from(String(body.archiveBase64), 'base64');
      }
      return null;
    }
    const raw = await readBinaryBody(req, 32 * 1024 * 1024);
    return raw.length ? raw : null;
  }

  async function performRestore(zipBuffer) {
    const res = await backup.restoreBackupFromZipBuffer(zipBuffer, {
      dbPath,
      uploadsDir,
      closeCurrentDb: () => { db.close(); },
      reopenDb: () => { db = createDatabase(dbPath, uploadsDir, nowFn); },
    });
    if (res.ok) broadcast('sync');
    return res;
  }

  async function runDailyBackupIfNeeded() {
    if (dbPath === ':memory:' || !db.isSetupCompleted()) return null;
    const state = db.readState();
    const dateKey = booking.currentBusinessDate(state, nowFn());
    const expectedName = `salon-backup-${dateKey}-daily.zip`;
    if (fs.existsSync(path.join(backupsDir, expectedName))) return null;
    return backup.saveBackupToDisk({
      sqlite: db.sqlite,
      uploadsDir,
      backupsDir,
      dateKey,
      salonName: state.salon.name,
      tag: 'daily',
      keepDaily: 14,
    });
  }

  let autoBackupTimer = null;
  if (options.enableAutoBackup && dbPath !== ':memory:') {
    autoBackupTimer = setInterval(() => {
      runDailyBackupIfNeeded().catch(() => {});
    }, 6 * 60 * 60 * 1000);
    if (typeof autoBackupTimer.unref === 'function') autoBackupTimer.unref();
  }

  function broadcast(event = 'sync') {
    const payload = `event: ${event}\ndata: ${Date.now()}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function getClientIp(req) {
    if (trustProxy) {
      const xff = req.headers['x-forwarded-for'];
      if (xff) return String(xff).split(',')[0].trim();
      const xri = req.headers['x-real-ip'];
      if (xri) return String(xri).trim();
    }
    return req.socket?.remoteAddress || '127.0.0.1';
  }

  function isSecureRequest(req) {
    if (cookieSecureMode === 'true' || cookieSecureMode === true) return true;
    if (cookieSecureMode === 'false' || cookieSecureMode === false) return false;
    if (isProduction) return true;
    if (req.socket?.encrypted) return true;
    if (trustProxy) {
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (proto === 'https') return true;
    }
    return false;
  }

  function makeSessionCookie(req, token, maxAgeSeconds) {
    const secure = isSecureRequest(req) ? '; Secure' : '';
    return `${config.SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
  }

  function rejectRateLimited(res, checkResult) {
    sendJson(
      res,
      429,
      validation.fail('RATE_LIMITED', { retryAfterSec: checkResult.retryAfterSec }),
      { 'Retry-After': String(checkResult.retryAfterSec) },
    );
  }

  function currentUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    return db.getSessionUser(cookies[config.SESSION_COOKIE]);
  }

  function requireSetup(res) {
    if (db.isSetupCompleted()) return true;
    sendJson(res, 503, validation.fail('SETUP_REQUIRED'));
    return false;
  }

  function requireRole(req, res, roles, { allowTempPassword = false } = {}) {
    if (!requireSetup(res)) return null;
    const user = currentUser(req);
    if (!user) {
      sendJson(res, 401, validation.fail('AUTH_REQUIRED'));
      return null;
    }
    if (!roles.includes(user.role)) {
      sendJson(res, 403, validation.fail('FORBIDDEN'));
      return null;
    }
    if (!allowTempPassword && user.mustChangePassword) {
      sendJson(res, 403, validation.fail('MUST_CHANGE_PASSWORD'));
      return null;
    }
    return user;
  }

  function statusFor(error) {
    if (
      error === 'NOT_FOUND' ||
      error === 'CLAIM_MISMATCH'
    ) return 404;
    if (error === 'AUTH_REQUIRED') return 401;
    if (
      error === 'FORBIDDEN' ||
      error === 'BAD_CREDENTIALS' ||
      error === 'ACCOUNT_DISABLED' ||
      error === 'ACCOUNT_PENDING' ||
      error === 'ACCOUNT_REJECTED' ||
      error === 'MUST_CHANGE_PASSWORD'
    ) return 403;
    if (
      error === 'TAKEN' ||
      error === 'DUPLICATE' ||
      error === 'PHONE_EXISTS' ||
      error === 'USERNAME_EXISTS' ||
      error === 'ALREADY_BILLED' ||
      error === 'ALREADY_CLAIMED' ||
      error === 'OFF_EXISTS' ||
      error === 'ANSWERED' ||
      error === 'APPROVAL_DONE' ||
      error === 'REVIEW_ALREADY_EXISTS' ||
      error === 'SETUP_ALREADY_DONE' ||
      error === 'TOO_MANY_BOOKINGS' ||
      error === 'WAITLIST_EXISTS' ||
      error === 'QUEUE_CLOSED' ||
      error === 'ALREADY_VOIDED' ||
      error === 'DRAWER_ALREADY_OPEN' ||
      error === 'DRAWER_CLOSED'
    ) return 409;
    if (error === 'RATE_LIMITED') return 429;
    if (error === 'SETUP_REQUIRED') return 503;
    return 400;
  }

  async function handleRequest(req, res) {
    const parsedUrl = new URL(req.url, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const method = req.method.toUpperCase();
    const clientIp = getClientIp(req);

    if (method === 'GET' && LEGACY_REDIRECTS[pathname]) {
      res.writeHead(302, { Location: LEGACY_REDIRECTS[pathname] });
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write('event: connected\ndata: ok\n\n');
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(': ping\n\n'); } catch {}
      }, 25000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        timezone: config.TIMEZONE,
        setupCompleted: db.isSetupCompleted(),
        time: nowFn().toISOString(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/setup/status') {
      sendJson(res, 200, { ok: true, setupCompleted: db.isSetupCompleted() });
      return;
    }

    if (method === 'POST' && pathname === '/api/setup') {
      const body = await readJsonBody(req);
      const result = db.completeSetup(body);
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      const maxAge = config.SESSION_TTL_DAYS * 86400;
      sendJson(res, 201, { ok: true, user: result.user }, { 'Set-Cookie': makeSessionCookie(req, result.token, maxAge) });
      return;
    }

    if (method === 'POST' && pathname === '/api/setup/restore') {
      if (db.isSetupCompleted()) {
        sendJson(res, 409, validation.fail('SETUP_ALREADY_DONE'));
        return;
      }
      const zipBuf = await extractBackupBuffer(req, { allowNamed: false });
      if (!zipBuf || !zipBuf.length) {
        sendJson(res, 400, validation.fail('BACKUP_INVALID'));
        return;
      }
      const result = await performRestore(zipBuf);
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    if (config.DATABASE_URL && (pathname.startsWith('/api/admin/backups') || pathname === '/api/setup/restore')) {
      sendJson(res, 400, { ok: false, error: 'BACKUP_UNAVAILABLE', message: 'النسخ الاحتياطي من هنا مش متاح مع Supabase. استخدم أدوات Supabase.' });
      return;
    }

    if (method === 'GET' && pathname === '/api/public') {
      if (!db.isSetupCompleted()) {
        sendJson(res, 200, { ok: true, setupCompleted: false, data: null });
        return;
      }
      sendJson(res, 200, { ok: true, setupCompleted: true, data: db.publicState(nowFn()) });
      return;
    }

    if (method === 'GET' && pathname === '/api/bookings/deposit-check') {
      if (!requireSetup(res)) return;
      const phone = parsedUrl.searchParams.get('phone') || '';
      const barberId = parsedUrl.searchParams.get('barberId') === booking.ANY_BARBER
        ? booking.ANY_BARBER
        : Number(parsedUrl.searchParams.get('barberId') || 0);
      const serviceIds = String(parsedUrl.searchParams.get('serviceIds') || '')
        .split(',')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      const state = db.readState();
      const resolved = serviceIds.length ? booking.resolveServices(state, serviceIds, barberId) : { ok: false };
      const totalPiasters = resolved.ok ? resolved.totalPricePiasters : 0;
      const depositRequiredPiasters = validation.isValidPhone(phone)
        ? booking.computeDepositRequirement(state, phone, totalPiasters, 'online')
        : 0;
      sendJson(res, 200, {
        ok: true,
        depositRequiredPiasters,
        vodafoneCashNumber: state.salon.vodafoneCashNumber || '',
        instapayHandle: state.salon.instapayHandle || '',
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/bookings') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const ipHit = db.rateLimiter.consume(`book:ip:${clientIp}`, { maxHits: 20, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!ipHit.allowed) { rejectRateLimited(res, ipHit); return; }
      const cleanPhone = validation.normalizePhone(body.phone || '');
      if (validation.isValidPhone(cleanPhone)) {
        const phoneHit = db.rateLimiter.consume(`book:phone:${cleanPhone}`, { maxHits: 6, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
        if (!phoneHit.allowed) { rejectRateLimited(res, phoneHit); return; }
      }

      let depositProofPath = '';
      if (body.depositProofData) {
        const proofImg = saveBase64Image(body.depositProofData, uploadsDir);
        if (!proofImg.ok) {
          sendJson(res, 400, proofImg);
          return;
        }
        depositProofPath = proofImg.photoPath;
      }

      const user = currentUser(req);
      const result = db.mutate((state) => booking.createBooking(state, {
        name: body.name,
        phone: body.phone,
        barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
        serviceId: Number(body.serviceId),
        serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
        date: body.date,
        start: Number(body.start),
        notes: body.notes,
        source: 'online',
        customerUserId: user?.role === 'customer' ? user.id : null,
        depositMethod: body.depositMethod || '',
        depositReference: body.depositReference || '',
        depositProofPath,
        payMethod: body.payMethod,
      }, nowFn()));
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/bookings/deposit') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const methodVal = ['vodafone_cash', 'instapay'].includes(body.depositMethod) ? body.depositMethod : '';
      const refVal = String(body.depositReference || '').trim().slice(0, 60);
      if (!methodVal || refVal.length < 3) {
        sendJson(res, 400, validation.fail('DEPOSIT_INVALID'));
        return;
      }
      let proofPath = '';
      if (body.depositProofData) {
        const imgRes = saveBase64Image(body.depositProofData, uploadsDir);
        if (!imgRes.ok) { sendJson(res, 400, imgRes); return; }
        proofPath = imgRes.photoPath;
      }
      const result = db.mutate((state) => {
        const appt = booking.findBooking(state, body.code || '', body.phone || '');
        if (!appt) return validation.fail('NOT_FOUND');
        if (appt.status !== 'pending_deposit') return validation.fail('DEPOSIT_INVALID');
        appt.depositMethod = methodVal;
        appt.depositReference = refVal;
        if (proofPath) appt.depositProofPath = proofPath;
        appt.depositStatus = 'pending_verification';
        return { ok: true, appointment: appt };
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/bookings/reschedule') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const result = db.mutate((state) => {
        const appt = booking.findBooking(state, body.code || '', body.phone || '');
        if (!appt) return validation.fail('NOT_FOUND');
        return booking.rescheduleBooking(state, appt.id, {
          date: body.date,
          start: Number(body.start),
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : (body.barberId ? Number(body.barberId) : null),
        }, nowFn(), { isStaff: false });
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/bookings/lookup') {
      if (!requireSetup(res)) return;
      const lookupHit = db.rateLimiter.consume(`lookup:ip:${clientIp}`, { maxHits: 30, windowMs: 5 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!lookupHit.allowed) { rejectRateLimited(res, lookupHit); return; }

      const code = parsedUrl.searchParams.get('code') || '';
      const phone = parsedUrl.searchParams.get('phone') || '';
      if (!validation.toLatinDigits(code).trim()) {
        sendJson(res, 400, { ok: false, error: 'CODE', message: 'اكتب رقم الحجز.' });
        return;
      }
      if (!validation.isValidPhone(phone)) {
        sendJson(res, 400, validation.fail('PHONE'));
        return;
      }
      const state = db.readState();
      const appointment = booking.findBooking(state, code, phone);
      if (!appointment) {
        sendJson(res, 404, validation.fail('NOT_FOUND'));
        return;
      }
      const existingReview = state.reviews.find((r) => r.appointmentId === appointment.id) || null;
      sendJson(res, 200, {
        ok: true,
        appointment,
        canCancel: booking.canCancel(appointment, nowFn(), state),
        canReschedule: booking.canSelfModify(appointment, state, nowFn()),
        review: existingReview,
        canReview: appointment.status === 'done' && !existingReview,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/bookings/cancel') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const result = db.mutate((state) => booking.cancelBooking(state, body.code || '', body.phone || '', nowFn(), { reason: body.reason || '' }));
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/queue/qr.svg') {
      if (!requireSetup(res)) return;
      const proto = isSecureRequest(req) ? 'https' : 'http';
      const host = req.headers.host || `${config.HOST}:${config.PORT}`;
      const queueUrl = `${proto}://${host}/?page=queue`;
      const svg = qr.renderSvg(queueUrl, { sizePx: 240 });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(svg);
      return;
    }

    if (method === 'GET' && pathname === '/api/queue/board') {
      if (!requireSetup(res)) return;
      const state = db.readState();
      const sched = queue.scheduleAllBarbers(state, nowFn());
      const barbers = state.barbers.filter((b) => b.isActive).map((b) => {
        const bSched = sched.byBarber.get(b.id);
        return {
          id: b.id,
          name: b.name,
          specialty: b.specialty,
          isWorking: Boolean(bSched?.isWorking),
          waitingCount: bSched ? bSched.items.length : 0,
          nextAvailableMin: bSched?.nextFreeMin ?? null,
          items: (bSched?.items || []).map((q) => ({
            ticketCode: q.ticketCode,
            dailyNumber: q.dailyNumber,
            status: q.status,
            duration: q.duration,
            positionAhead: q.positionAhead,
            estimatedStart: q.estimatedStart,
            estimatedEnd: q.estimatedEnd,
            waitMinutes: q.waitMinutes,
          })),
        };
      });
      sendJson(res, 200, { ok: true, businessDate: sched.businessDate, barbers });
      return;
    }

    if (method === 'GET' && pathname === '/api/queue/ticket') {
      if (!requireSetup(res)) return;
      const code = validation.toLatinDigits(parsedUrl.searchParams.get('code') || '').trim().toUpperCase();
      if (!code) {
        sendJson(res, 400, validation.fail('QUEUE_NOT_FOUND'));
        return;
      }
      const state = db.readState();
      const now = nowFn();
      const raw = state.queueEntries.find((q) => q.ticketCode === code);
      if (!raw) {
        sendJson(res, 404, validation.fail('QUEUE_NOT_FOUND'));
        return;
      }
      const bSched = queue.scheduleForBarber(state, raw.barberId, raw.businessDate, now);
      const projected = bSched.items.find((i) => i.id === raw.id);
      const barber = state.barbers.find((b) => b.id === raw.barberId);
      const existingReview = state.reviews.find((r) => r.queueEntryId === raw.id) || null;
      sendJson(res, 200, {
        ok: true,
        ticket: {
          id: raw.id,
          ticketCode: raw.ticketCode,
          dailyNumber: raw.dailyNumber,
          businessDate: raw.businessDate,
          barberId: raw.barberId,
          barberName: barber?.name || '',
          services: raw.services,
          duration: raw.duration,
          pricePiasters: raw.pricePiasters,
          status: raw.status,
          positionAhead: projected?.positionAhead ?? 0,
          estimatedStart: projected?.estimatedStart ?? null,
          estimatedEnd: projected?.estimatedEnd ?? null,
          waitMinutes: projected?.waitMinutes ?? 0,
          review: existingReview,
          canReview: raw.status === 'done' && !existingReview,
        },
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/reviews') {
      if (!requireSetup(res)) return;
      const ipHit = db.rateLimiter.consume(`review:ip:${clientIp}`, { maxHits: 20, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!ipHit.allowed) { rejectRateLimited(res, ipHit); return; }
      const body = await readJsonBody(req);
      const user = currentUser(req);
      const result = db.mutate((state) => {
        const cleanCode = validation.toLatinDigits(body.code || '').trim().toUpperCase();
        const cleanPhone = validation.normalizePhone(body.phone || '');
        const apptId = body.appointmentId ? Number(body.appointmentId) : null;
        const queueId = body.queueEntryId ? Number(body.queueEntryId) : null;

        let target = null;
        let isAppt = false;
        if (apptId) {
          target = state.appointments.find((a) => a.id === apptId);
          isAppt = true;
        } else if (queueId) {
          target = state.queueEntries.find((q) => q.id === queueId);
          isAppt = false;
        } else if (cleanCode && validation.isValidPhone(cleanPhone)) {
          target = state.appointments.find((a) => a.code === cleanCode && a.phone === cleanPhone);
          if (target) {
            isAppt = true;
          } else {
            target = state.queueEntries.find((q) => q.ticketCode === cleanCode && q.phone === cleanPhone);
            isAppt = false;
          }
        }
        if (!target) return validation.fail('NOT_FOUND');

        const targetCode = String(isAppt ? target.code : target.ticketCode).toUpperCase();
        const matchesCodePhone = Boolean(cleanCode && cleanPhone && targetCode === cleanCode && target.phone === cleanPhone);
        const matchesLoggedCustomer = user?.role === 'customer' && target.customerUserId === user.id;
        if (!matchesLoggedCustomer && !matchesCodePhone) {
          return validation.fail('FORBIDDEN');
        }

        if (target.status !== 'done') return validation.fail('REVIEW_NOT_ALLOWED');

        const duplicate = state.reviews.some((r) => (isAppt ? r.appointmentId === target.id : r.queueEntryId === target.id));
        if (duplicate) return validation.fail('REVIEW_ALREADY_EXISTS');

        const rating = Number(body.rating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) return validation.fail('REVIEW_RATING');
        const comment = String(body.comment || '').trim().slice(0, 300);

        const nextId = state.reviews.reduce((m, r) => Math.max(m, r.id), 0) + 1;
        const review = {
          id: nextId,
          appointmentId: isAppt ? target.id : null,
          queueEntryId: isAppt ? null : target.id,
          barberId: target.barberId,
          customerUserId: target.customerUserId ?? (user?.role === 'customer' ? user.id : null),
          customerPhone: target.phone || cleanPhone || '',
          customerName: target.customerName || user?.displayName || 'عميل',
          rating,
          comment,
          isVisible: true,
          createdAt: nowFn().toISOString(),
        };
        state.reviews.push(review);
        return { ok: true, review };
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/queue/join') {
      if (!requireSetup(res)) return;
      const ipHit = db.rateLimiter.consume(`qjoin:ip:${clientIp}`, { maxHits: 12, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!ipHit.allowed) { rejectRateLimited(res, ipHit); return; }
      const body = await readJsonBody(req);
      const user = currentUser(req);
      const result = db.mutate((state) => queue.joinQueue(state, {
        name: body.name,
        phone: body.phone || '',
        barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
        serviceId: Number(body.serviceId || 0),
        serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
        notes: body.notes || '',
        source: 'qr',
        customerUserId: user?.role === 'customer' ? user.id : null,
      }, nowFn()));
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/waitlist') {
      if (!requireSetup(res)) return;
      const ipHit = db.rateLimiter.consume(`wait:ip:${clientIp}`, { maxHits: 10, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!ipHit.allowed) { rejectRateLimited(res, ipHit); return; }
      const body = await readJsonBody(req);
      const user = currentUser(req);
      const result = db.mutate((state) => {
        if (!validation.isValidName(body.name)) return validation.fail('NAME');
        if (!validation.isValidPhone(body.phone)) return validation.fail('PHONE');
        const dateErr = booking.checkDate(state, body.date, nowFn());
        if (dateErr) return validation.fail(dateErr);
        const serviceIds = booking.normalizeServiceIds(body);
        const barberId = body.barberId && body.barberId !== booking.ANY_BARBER ? Number(body.barberId) : null;
        if (barberId && !state.barbers.some((b) => b.id === barberId && b.isActive)) return validation.fail('BARBER');
        const resolved = booking.resolveServices(state, serviceIds, barberId);
        if (!resolved.ok) return validation.fail(resolved.error);
        const cleanPhone = validation.normalizePhone(body.phone);
        if (state.waitlistEntries.some((w) => w.status === 'waiting' && w.date === body.date && w.phone === cleanPhone)) {
          return validation.fail('WAITLIST_EXISTS');
        }
        const entry = {
          id: state.waitlistEntries.reduce((m, w) => Math.max(m, w.id), 0) + 1,
          customerUserId: user?.role === 'customer' ? user.id : null,
          customerName: validation.cleanName(body.name),
          phone: cleanPhone,
          barberId,
          date: body.date,
          serviceIds,
          durationMin: resolved.totalDuration,
          preferredPeriod: ['morning', 'evening', 'any'].includes(body.preferredPeriod) ? body.preferredPeriod : 'any',
          status: 'waiting',
          notifiedAt: '',
          notes: String(body.notes || '').trim().slice(0, 200),
          createdAt: nowFn().toISOString(),
        };
        state.waitlistEntries.push(entry);
        return { ok: true, entry };
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/requests') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const ipHit = db.rateLimiter.consume(`req:ip:${clientIp}`, { maxHits: 15, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!ipHit.allowed) { rejectRateLimited(res, ipHit); return; }
      const cleanPhone = validation.normalizePhone(body.phone || '');
      if (validation.isValidPhone(cleanPhone)) {
        const phoneHit = db.rateLimiter.consume(`req:phone:${cleanPhone}`, { maxHits: 5, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
        if (!phoneHit.allowed) { rejectRateLimited(res, phoneHit); return; }
      }

      const imgResult = saveBase64Image(body.photoData || '', uploadsDir);
      if (!imgResult.ok) {
        sendJson(res, 400, imgResult);
        return;
      }
      const user = currentUser(req);
      const result = db.mutate((state) => requests.createRequest(state, {
        name: body.name,
        phone: body.phone,
        barberId: Number(body.barberId),
        serviceId: Number(body.serviceId),
        date: body.date,
        start: Number(body.start),
        details: body.details,
        pricePiasters: body.pricePiasters,
        photo: imgResult.photoPath,
        payMethod: body.payMethod,
        customerUserId: user?.role === 'customer' ? user.id : null,
      }, nowFn()));
      if (!result.ok) {
        if (imgResult.filePath && fs.existsSync(imgResult.filePath)) {
          fs.unlinkSync(imgResult.filePath);
        }
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/requests/lookup') {
      if (!requireSetup(res)) return;
      const lookupHit = db.rateLimiter.consume(`lookup:ip:${clientIp}`, { maxHits: 30, windowMs: 5 * 60 * 1000, blockMs: 10 * 60 * 1000 });
      if (!lookupHit.allowed) { rejectRateLimited(res, lookupHit); return; }

      const body = await readJsonBody(req);
      const state = db.readState();
      const queries = Array.isArray(body.items)
        ? body.items
        : [{ code: body.code || '', phone: body.phone || '' }];
      const found = [];
      const seen = new Set();
      for (const q of queries.slice(0, 20)) {
        const cleanCode = validation.toLatinDigits(q.code || '').trim();
        const cleanPhone = validation.normalizePhone(q.phone || '');
        if (!cleanCode || !validation.isValidPhone(cleanPhone)) continue;
        const match = state.requests.find((r) => r.code === cleanCode && r.phone === cleanPhone);
        if (match && !seen.has(match.id)) {
          seen.add(match.id);
          found.push(match);
        }
      }
      sendJson(res, 200, { ok: true, requests: found.reverse() });
      return;
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const setupCompleted = db.isSetupCompleted();
      const user = setupCompleted ? currentUser(req) : null;
      sendJson(res, 200, { ok: true, setupCompleted, user });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      if (!requireSetup(res)) return;
      const body = await readJsonBody(req);
      const identifier = String(body.username || body.identifier || '').trim().toLowerCase();
      const ipScope = `login:ip:${clientIp}`;
      const idScope = `login:id:${identifier || 'empty'}`;

      const ipCheck = db.rateLimiter.check(ipScope);
      if (!ipCheck.allowed) { rejectRateLimited(res, ipCheck); return; }
      const idCheck = db.rateLimiter.check(idScope);
      if (!idCheck.allowed) { rejectRateLimited(res, idCheck); return; }

      const result = db.authenticateUser(identifier, body.password);
      if (!result.ok) {
        const ipRes = db.rateLimiter.consume(ipScope, { maxHits: 20, windowMs: 15 * 60 * 1000, blockMs: 15 * 60 * 1000 });
        const idRes = db.rateLimiter.consume(idScope, { maxHits: 5, windowMs: 15 * 60 * 1000, blockMs: 15 * 60 * 1000 });
        if (!ipRes.allowed) { rejectRateLimited(res, ipRes); return; }
        if (!idRes.allowed) { rejectRateLimited(res, idRes); return; }
        sendJson(res, statusFor(result.error), validation.fail(result.error));
        return;
      }

      db.rateLimiter.reset(idScope);
      const maxAge = config.SESSION_TTL_DAYS * 86400;
      sendJson(res, 200, { ok: true, user: result.user }, { 'Set-Cookie': makeSessionCookie(req, result.token, maxAge) });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const cookies = parseCookies(req.headers.cookie);
      db.deleteSession(cookies[config.SESSION_COOKIE]);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': makeSessionCookie(req, '', 0) });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/password') {
      const user = requireRole(req, res, ['admin', 'barber', 'cashier', 'customer'], { allowTempPassword: true });
      if (!user) return;
      const body = await readJsonBody(req);
      const result = db.changePassword(user.id, body.currentPassword, body.newPassword);
      if (!result.ok) {
        sendJson(res, 400, validation.fail(result.error));
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/register/customer') {
      if (!requireSetup(res)) return;
      const regHit = db.rateLimiter.consume(`reg:ip:${clientIp}`, { maxHits: 10, windowMs: 15 * 60 * 1000, blockMs: 15 * 60 * 1000 });
      if (!regHit.allowed) { rejectRateLimited(res, regHit); return; }
      const body = await readJsonBody(req);
      const result = db.registerCustomer({
        name: body.name,
        phone: body.phone,
        password: body.password,
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      const maxAge = config.SESSION_TTL_DAYS * 86400;
      sendJson(res, 201, { ok: true, user: result.user }, { 'Set-Cookie': makeSessionCookie(req, result.token, maxAge) });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/register/barber') {
      if (!requireSetup(res)) return;
      const regHit = db.rateLimiter.consume(`reg:ip:${clientIp}`, { maxHits: 10, windowMs: 15 * 60 * 1000, blockMs: 15 * 60 * 1000 });
      if (!regHit.allowed) { rejectRateLimited(res, regHit); return; }
      const body = await readJsonBody(req);
      const result = db.registerBarber({
        displayName: body.displayName,
        username: body.username,
        phone: body.phone,
        specialty: body.specialty,
        password: body.password,
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, { ok: true, user: result.user });
      return;
    }

    if (pathname.startsWith('/api/customer/')) {
      const user = requireRole(req, res, ['customer']);
      if (!user) return;

      if (method === 'GET' && pathname === '/api/customer/dashboard') {
        const data = db.getCustomerDashboard(user, nowFn());
        if (!data) {
          sendJson(res, 404, validation.fail('NOT_FOUND'));
          return;
        }
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (method === 'PUT' && pathname === '/api/customer/profile') {
        const body = await readJsonBody(req);
        const result = db.updateCustomerProfile(user.id, {
          displayName: body.displayName,
          favoriteBarberId: body.favoriteBarberId,
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && pathname === '/api/customer/claim-booking') {
        const claimHit = db.rateLimiter.consume(`claim:user:${user.id}`, { maxHits: 10, windowMs: 10 * 60 * 1000, blockMs: 10 * 60 * 1000 });
        if (!claimHit.allowed) { rejectRateLimited(res, claimHit); return; }
        const body = await readJsonBody(req);
        const result = db.claimBookingToCustomer(user, {
          code: body.code,
          phone: body.phone,
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const custCancelMatch = pathname.match(/^\/api\/customer\/bookings\/(\d+)\/cancel$/);
      if (method === 'POST' && custCancelMatch) {
        const apptId = Number(custCancelMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const result = db.mutate((state) => {
          const appt = state.appointments.find((a) => a.id === apptId);
          if (!appt) return validation.fail('NOT_FOUND');
          if (appt.customerUserId !== user.id) return validation.fail('FORBIDDEN');
          return booking.cancelBooking(state, appt.code, appt.phone, nowFn(), { reason: body.reason || '' });
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const custReschedMatch = pathname.match(/^\/api\/customer\/bookings\/(\d+)\/reschedule$/);
      if (method === 'POST' && custReschedMatch) {
        const apptId = Number(custReschedMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => {
          const appt = state.appointments.find((a) => a.id === apptId);
          if (!appt) return validation.fail('NOT_FOUND');
          if (appt.customerUserId !== user.id) return validation.fail('FORBIDDEN');
          return booking.rescheduleBooking(state, apptId, {
            date: body.date,
            start: Number(body.start),
            barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : (body.barberId ? Number(body.barberId) : null),
          }, nowFn(), { isStaff: false });
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }
    }

    if (pathname.startsWith('/api/cashier/')) {
      const user = requireRole(req, res, ['cashier', 'admin']);
      if (!user) return;

      if (method === 'GET' && pathname === '/api/cashier/state') {
        const state = db.readState();
        const now = nowFn();
        const sched = queue.scheduleAllBarbers(state, now);
        const today = sched.businessDate;
        const barberNameMap = new Map(state.barbers.map((b) => [b.id, b.name]));
        const drawerSummary = shop.computeDrawerSummary(state, today);
        sendJson(res, 200, {
          ok: true,
          businessDate: today,
          data: {
            salon: state.salon,
            barbers: state.barbers,
            services: state.services,
            barberServices: state.barberServices,
            workingHours: state.workingHours,
            barberWorkingHours: state.barberWorkingHours,
            barberBreaks: state.barberBreaks,
            daysOff: state.daysOff,
            products: state.products,
            appointments: state.appointments.filter((a) => a.date >= time.addDays(today, -1)),
            queueEntries: [
              ...sched.items.map((i) => ({ ...i, barberName: barberNameMap.get(i.barberId) || '' })),
              ...state.queueEntries
                .filter((q) => q.businessDate === today && !queue.ACTIVE_QUEUE_STATUSES.has(q.status))
                .map((q) => ({ ...q, barberName: barberNameMap.get(q.barberId) || '' })),
            ],
            waitlistEntries: state.waitlistEntries.filter((w) => w.date >= today && w.status !== 'cancelled'),
            notifications: state.notifications.filter((n) => n.targetRole === 'cashier').slice(-20).reverse(),
            sales: state.sales.filter((s) => s.date === today),
            expenses: state.expenses.filter((e) => e.date === today),
            customerProfiles: state.customerProfiles,
            barberRatings: retention.barberRatingsSummary(state.reviews),
            drawerSummary,
          },
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/drawer/open') {
        const body = await readJsonBody(req);
        const now = nowFn();
        const result = db.mutate((state) => {
          const bDate = body.businessDate && time.isValidDateKey(body.businessDate)
            ? body.businessDate
            : booking.currentBusinessDate(state, now);
          return shop.openCashDrawer(state, {
            businessDate: bDate,
            openingBalancePiasters: body.openingBalancePiasters,
            notes: body.notes || '',
            actor: user,
          }, now);
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'DRAWER_OPENED',
          entityType: 'cash_drawer',
          entityId: result.drawer.id,
          after: result.drawer,
        });
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/drawer/close') {
        const body = await readJsonBody(req);
        const now = nowFn();
        const result = db.mutate((state) => {
          const bDate = body.businessDate && time.isValidDateKey(body.businessDate)
            ? body.businessDate
            : booking.currentBusinessDate(state, now);
          return shop.closeCashDrawer(state, {
            businessDate: bDate,
            actualCashPiasters: body.actualCashPiasters,
            notes: body.notes || '',
            actor: user,
          }, now);
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'DRAWER_CLOSED',
          entityType: 'cash_drawer',
          entityId: result.drawer.id,
          after: result.drawer,
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/bookings') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.createBooking(state, {
          name: body.name,
          phone: body.phone,
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
          serviceId: Number(body.serviceId),
          serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
          date: body.date,
          start: Number(body.start),
          notes: body.notes,
          source: 'walkin',
          skipDeposit: true,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      const cashierApptMatch = pathname.match(/^\/api\/cashier\/appointments\/(\d+)\/status$/);
      if (method === 'PATCH' && cashierApptMatch) {
        const id = Number(cashierApptMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.changeStatus(state, id, body.status, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const cashierReschedMatch = pathname.match(/^\/api\/cashier\/appointments\/(\d+)\/reschedule$/);
      if (method === 'PATCH' && cashierReschedMatch) {
        const id = Number(cashierReschedMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.rescheduleBooking(state, id, {
          date: body.date,
          start: Number(body.start),
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : (body.barberId ? Number(body.barberId) : null),
        }, nowFn(), { isStaff: true }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const cashierDepMatch = pathname.match(/^\/api\/cashier\/appointments\/(\d+)\/deposit$/);
      if (method === 'POST' && cashierDepMatch) {
        const id = Number(cashierDepMatch[1]);
        const body = await readJsonBody(req);
        const approve = Boolean(body.approve);
        const now = nowFn();
        const result = db.mutate((state) => {
          const appt = state.appointments.find((a) => a.id === id);
          if (!appt) return validation.fail('NOT_FOUND');
          if (appt.depositRequiredPiasters <= 0) return validation.fail('DEPOSIT_INVALID');
          if (approve) {
            appt.depositStatus = 'verified';
            appt.depositVerifiedBy = user.id;
            appt.depositVerifiedAt = now.toISOString();
            if (appt.status === 'pending_deposit') appt.status = 'confirmed';
          } else {
            appt.depositStatus = 'rejected';
            appt.depositVerifiedBy = user.id;
            appt.depositVerifiedAt = now.toISOString();
            appt.status = 'cancelled';
            appt.cancelledAt = now.toISOString();
            appt.cancelReason = String(body.reason || 'رفض العربون').slice(0, 200);
            booking.notifyWaitlistForSlot(state, appt, now);
          }
          return { ok: true, appointment: appt };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: approve ? 'DEPOSIT_VERIFIED' : 'DEPOSIT_REJECTED',
          entityType: 'appointment',
          entityId: id,
          reason: body.reason || '',
          after: { depositStatus: result.appointment.depositStatus, status: result.appointment.status },
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/queue/join') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => queue.joinQueue(state, {
          name: body.name,
          phone: body.phone || '',
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
          serviceId: Number(body.serviceId || 0),
          serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
          notes: body.notes || '',
          source: 'reception',
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      const cashierQueueMatch = pathname.match(/^\/api\/cashier\/queue\/(\d+)\/status$/);
      if (method === 'PATCH' && cashierQueueMatch) {
        const id = Number(cashierQueueMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => queue.changeQueueStatus(state, id, body.status, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const cashierWaitMatch = pathname.match(/^\/api\/cashier\/waitlist\/(\d+)\/status$/);
      if (method === 'POST' && cashierWaitMatch) {
        const id = Number(cashierWaitMatch[1]);
        const body = await readJsonBody(req);
        const nextStatus = body.status;
        if (!['waiting', 'notified', 'booked', 'cancelled'].includes(nextStatus)) {
          sendJson(res, 400, validation.fail('STATUS'));
          return;
        }
        const result = db.mutate((state) => {
          const entry = state.waitlistEntries.find((w) => w.id === id);
          if (!entry) return validation.fail('NOT_FOUND');
          entry.status = nextStatus;
          if (nextStatus === 'notified') entry.notifiedAt = nowFn().toISOString();
          return { ok: true, entry };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/notifications/read') {
        const result = db.mutate((state) => {
          for (const n of state.notifications) {
            if (n.targetRole === 'cashier') n.isRead = true;
          }
          return { ok: true };
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/sales') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.createSale(state, {
          appointmentId: body.appointmentId ? Number(body.appointmentId) : null,
          queueEntryId: body.queueEntryId ? Number(body.queueEntryId) : null,
          barberId: body.barberId ? Number(body.barberId) : null,
          customerName: body.customerName || '',
          phone: body.phone || '',
          services: Array.isArray(body.services) ? body.services : [],
          products: Array.isArray(body.products) ? body.products : [],
          discountPiasters: body.discountPiasters,
          loyaltyDiscountPiasters: body.loyaltyDiscountPiasters,
          redeemLoyalty: Boolean(body.redeemLoyalty),
          tipPiasters: body.tipPiasters,
          payment: body.payment,
          payments: body.payments,
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/cashier/expenses') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.addExpense(state, {
          title: body.title,
          category: body.category,
          amountPiasters: body.amountPiasters,
          date: body.date,
          paidFromDrawer: body.paidFromDrawer !== false,
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/barber/dashboard') {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const now = nowFn();
      const state = db.readState();
      const today = booking.currentBusinessDate(state, now);
      const date = parsedUrl.searchParams.get('date') || today;
      const requestedBarber = Number(parsedUrl.searchParams.get('barberId'));
      const barberId = user.role === 'barber'
        ? user.barberId
        : (requestedBarber || user.barberId || state.barbers.find((b) => b.isActive)?.id || state.barbers[0]?.id);
      const barber = state.barbers.find((b) => b.id === barberId);
      if (!barber) {
        sendJson(res, 404, validation.fail('BARBER'));
        return;
      }

      const dayAppointments = state.appointments
        .filter((a) => a.barberId === barberId && a.date === date)
        .sort((a, b) => a.start - b.start);
      const qSched = queue.scheduleForBarber(state, barberId, date, now);
      const dayQueue = [
        ...qSched.items,
        ...state.queueEntries.filter((q) => q.barberId === barberId && q.businessDate === date && !queue.ACTIVE_QUEUE_STATUSES.has(q.status)),
      ];
      const barberRequests = state.requests
        .filter((r) => r.barberId === barberId)
        .reverse();
      const todayStatement = shop.barberStatement(state, barberId, today, today);
      const monthStatement = shop.barberStatement(state, barberId, time.addDays(today, -29), today);
      const billedApptIds = new Set(state.sales.filter((s) => !s.isVoided).map((s) => s.appointmentId).filter(Boolean));
      const billedQueueIds = new Set(state.sales.filter((s) => !s.isVoided).map((s) => s.queueEntryId).filter(Boolean));

      sendJson(res, 200, {
        ok: true,
        barber,
        date,
        salon: state.salon,
        services: state.services,
        barberServices: state.barberServices.filter((bs) => bs.barberId === barberId),
        barberBreaks: state.barberBreaks.filter((b) => b.barberId === barberId),
        barberWorkingHours: state.barberWorkingHours.filter((h) => h.barberId === barberId),
        appointments: dayAppointments.map((a) => ({ ...a, isBilled: billedApptIds.has(a.id) })),
        queueEntries: dayQueue.map((q) => ({ ...q, isBilled: billedQueueIds.has(q.id) })),
        summary: admin.daySummary(dayAppointments, dayQueue),
        requests: barberRequests,
        photos: state.barberPhotos.filter((p) => p.barberId === barberId).sort((a, b) => b.id - a.id),
        reviews: state.reviews.filter((r) => r.barberId === barberId && r.isVisible !== false).sort((a, b) => b.id - a.id),
        ratingSummary: retention.barberRatingsSummary(state.reviews)[barberId] || { count: 0, average: 0 },
        statement: monthStatement,
        todayStatement,
        stats: {
          todayEarnedPiasters: todayStatement ? todayStatement.servicesRevenuePiasters + todayStatement.productsRevenuePiasters : 0,
          todayCommissionPiasters: todayStatement ? (todayStatement.serviceCommissionPiasters + todayStatement.productCommissionPiasters + todayStatement.tipsPiasters) : 0,
          monthEarnedPiasters: monthStatement ? (monthStatement.servicesRevenuePiasters + monthStatement.productsRevenuePiasters) : 0,
          monthNetPayablePiasters: monthStatement ? monthStatement.netPayablePiasters : 0,
          pendingRequests: barberRequests.filter((r) => r.status === 'pending').length,
        },
      });
      return;
    }

    const barberApptMatch = pathname.match(/^\/api\/barber\/appointments\/(\d+)\/status$/);
    if (method === 'PATCH' && barberApptMatch) {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const id = Number(barberApptMatch[1]);
      const body = await readJsonBody(req);
      const result = db.mutate((state) => {
        const appt = state.appointments.find((a) => a.id === id);
        if (!appt) return validation.fail('NOT_FOUND');
        if (user.role === 'barber' && appt.barberId !== user.barberId) return validation.fail('FORBIDDEN');
        return booking.changeStatus(state, id, body.status, nowFn());
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    const barberReschedMatch = pathname.match(/^\/api\/barber\/appointments\/(\d+)\/reschedule$/);
    if (method === 'PATCH' && barberReschedMatch) {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const id = Number(barberReschedMatch[1]);
      const body = await readJsonBody(req);
      const result = db.mutate((state) => {
        const appt = state.appointments.find((a) => a.id === id);
        if (!appt) return validation.fail('NOT_FOUND');
        if (user.role === 'barber' && appt.barberId !== user.barberId) return validation.fail('FORBIDDEN');
        return booking.rescheduleBooking(state, id, {
          date: body.date,
          start: Number(body.start),
          barberId: user.role === 'barber' ? user.barberId : (body.barberId ? Number(body.barberId) : null),
        }, nowFn(), { isStaff: true });
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    const barberQueueMatch = pathname.match(/^\/api\/barber\/queue\/(\d+)\/status$/);
    if (method === 'PATCH' && barberQueueMatch) {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const id = Number(barberQueueMatch[1]);
      const body = await readJsonBody(req);
      const result = db.mutate((state) => {
        const entry = state.queueEntries.find((q) => q.id === id);
        if (!entry) return validation.fail('QUEUE_NOT_FOUND');
        if (user.role === 'barber' && entry.barberId !== user.barberId) return validation.fail('FORBIDDEN');
        return queue.changeQueueStatus(state, id, body.status, nowFn());
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    const barberReqMatch = pathname.match(/^\/api\/barber\/requests\/(\d+)\/answer$/);
    if (method === 'POST' && barberReqMatch) {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const id = Number(barberReqMatch[1]);
      const body = await readJsonBody(req);
      const result = db.mutate((state) => {
        const item = state.requests.find((r) => r.id === id);
        if (!item) return validation.fail('NOT_FOUND');
        if (user.role === 'barber' && item.barberId !== user.barberId) return validation.fail('FORBIDDEN');
        return requests.answerRequest(state, id, Boolean(body.accept), nowFn(), body.replyNote || '');
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/barber/photos') {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const body = await readJsonBody(req);
      if (!body.photoData) {
        sendJson(res, 400, validation.fail('PHOTO_REQUIRED'));
        return;
      }
      const targetBarberId = user.role === 'barber' ? user.barberId : Number(body.barberId || user.barberId || 0);
      const imgResult = saveBase64Image(body.photoData, uploadsDir);
      if (!imgResult.ok || !imgResult.photoPath) {
        sendJson(res, statusFor(imgResult.error || 'BAD_IMAGE'), imgResult.ok ? validation.fail('BAD_IMAGE') : imgResult);
        return;
      }
      const result = db.mutate((state) => {
        if (!state.barbers.some((b) => b.id === targetBarberId)) return validation.fail('BARBER');
        const nextId = state.barberPhotos.reduce((m, p) => Math.max(m, p.id), 0) + 1;
        const caption = String(body.caption || '').trim().slice(0, 120);
        const photo = {
          id: nextId,
          barberId: targetBarberId,
          photoPath: imgResult.photoPath,
          caption,
          status: 'pending',
          uploadedBy: user.id,
          reviewedBy: null,
          reviewNote: '',
          createdAt: nowFn().toISOString(),
          reviewedAt: '',
        };
        state.barberPhotos.push(photo);
        return { ok: true, photo };
      });
      if (!result.ok) {
        if (imgResult.filePath && fs.existsSync(imgResult.filePath)) fs.unlinkSync(imgResult.filePath);
        sendJson(res, statusFor(result.error), result);
        return;
      }
      broadcast('sync');
      sendJson(res, 201, result);
      return;
    }

    const barberPhotoDelMatch = pathname.match(/^\/api\/barber\/photos\/(\d+)$/);
    if (method === 'DELETE' && barberPhotoDelMatch) {
      const user = requireRole(req, res, ['barber', 'admin']);
      if (!user) return;
      const id = Number(barberPhotoDelMatch[1]);
      let removedPath = '';
      const result = db.mutate((state) => {
        const idx = state.barberPhotos.findIndex((p) => p.id === id);
        if (idx === -1) return validation.fail('NOT_FOUND');
        const photo = state.barberPhotos[idx];
        if (user.role === 'barber' && photo.barberId !== user.barberId) return validation.fail('FORBIDDEN');
        removedPath = photo.photoPath;
        state.barberPhotos.splice(idx, 1);
        return { ok: true };
      });
      if (!result.ok) {
        sendJson(res, statusFor(result.error), result);
        return;
      }
      if (removedPath) {
        const fp = safeResolve(uploadsDir, path.basename(removedPath));
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      broadcast('sync');
      sendJson(res, 200, result);
      return;
    }

    if (pathname.startsWith('/api/admin/')) {
      const user = requireRole(req, res, ['admin']);
      if (!user) return;

      if (method === 'GET' && pathname === '/api/admin/state') {
        const state = db.readState();
        const sched = queue.scheduleAllBarbers(state, nowFn());
        const drawerSummary = shop.computeDrawerSummary(state, sched.businessDate);
        const users = db.listUsers();
        const overview = {
          ...shop.managerOverview(state, sched.businessDate),
          pendingBarbersCount: users.filter((u) => u.role === 'barber' && u.approvalStatus === 'pending').length,
        };
        sendJson(res, 200, {
          ok: true,
          businessDate: sched.businessDate,
          data: {
            ...state,
            projectedQueue: sched.items,
            barberRatings: retention.barberRatingsSummary(state.reviews),
            drawerSummary,
            overview,
            backups: backup.listBackups(backupsDir),
            auditLogs: db.listAuditLogs(100),
            users,
          },
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const state = db.readState();
        const sched = queue.scheduleAllBarbers(state, nowFn());
        const users = db.listUsers();
        const overview = {
          ...shop.managerOverview(state, sched.businessDate),
          pendingBarbersCount: users.filter((u) => u.role === 'barber' && u.approvalStatus === 'pending').length,
        };
        sendJson(res, 200, { ok: true, overview });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/backups') {
        sendJson(res, 200, { ok: true, backups: backup.listBackups(backupsDir) });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/backups') {
        if (dbPath === ':memory:') {
          sendJson(res, 400, validation.fail('BACKUP_DISABLED'));
          return;
        }
        const state = db.readState();
        const dateKey = booking.currentBusinessDate(state, nowFn());
        const saved = await backup.saveBackupToDisk({
          sqlite: db.sqlite,
          uploadsDir,
          backupsDir,
          dateKey,
          salonName: state.salon.name,
          tag: 'manual',
        });
        db.recordAuditLog({
          actor: user,
          action: 'BACKUP_CREATED',
          entityType: 'backup',
          after: saved.backup,
        });
        sendJson(res, 201, { ok: true, backup: saved.backup, backups: backup.listBackups(backupsDir) });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/backups/download') {
        const requested = parsedUrl.searchParams.get('file');
        let buf;
        let dlName;
        if (requested) {
          const fp = backup.resolveBackupFile(backupsDir, requested);
          if (!fp) {
            sendJson(res, 404, validation.fail('NOT_FOUND'));
            return;
          }
          buf = fs.readFileSync(fp);
          dlName = path.basename(fp);
        } else {
          const state = db.readState();
          const dateKey = booking.currentBusinessDate(state, nowFn());
          const arch = await backup.createBackupZipBuffer({
            sqlite: db.sqlite,
            uploadsDir,
            salonName: state.salon.name,
          });
          buf = arch.zipBuffer;
          dlName = `salon-backup-${dateKey}.zip`;
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${dlName}"`,
          'Content-Length': String(buf.length),
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/backups/restore') {
        const zipBuf = await extractBackupBuffer(req, { allowNamed: true });
        if (!zipBuf || !zipBuf.length) {
          sendJson(res, 400, validation.fail('BACKUP_INVALID'));
          return;
        }
        const result = await performRestore(zipBuf);
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'BACKUP_RESTORED',
          entityType: 'backup',
          after: result.manifest || { restoredUploads: result.restoredUploads },
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/bookings') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.createBooking(state, {
          name: body.name,
          phone: body.phone,
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
          serviceId: Number(body.serviceId),
          serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
          date: body.date,
          start: Number(body.start),
          notes: body.notes,
          source: 'walkin',
          skipDeposit: true,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      const adminApptMatch = pathname.match(/^\/api\/admin\/appointments\/(\d+)\/status$/);
      if (method === 'PATCH' && adminApptMatch) {
        const id = Number(adminApptMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.changeStatus(state, id, body.status, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const adminReschedMatch = pathname.match(/^\/api\/admin\/appointments\/(\d+)\/reschedule$/);
      if (method === 'PATCH' && adminReschedMatch) {
        const id = Number(adminReschedMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => booking.rescheduleBooking(state, id, {
          date: body.date,
          start: Number(body.start),
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : (body.barberId ? Number(body.barberId) : null),
        }, nowFn(), { isStaff: true }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const adminDepMatch = pathname.match(/^\/api\/admin\/appointments\/(\d+)\/deposit$/);
      if (method === 'POST' && adminDepMatch) {
        const id = Number(adminDepMatch[1]);
        const body = await readJsonBody(req);
        const approve = Boolean(body.approve);
        const now = nowFn();
        const result = db.mutate((state) => {
          const appt = state.appointments.find((a) => a.id === id);
          if (!appt) return validation.fail('NOT_FOUND');
          if (appt.depositRequiredPiasters <= 0) return validation.fail('DEPOSIT_INVALID');
          if (approve) {
            appt.depositStatus = 'verified';
            appt.depositVerifiedBy = user.id;
            appt.depositVerifiedAt = now.toISOString();
            if (appt.status === 'pending_deposit') appt.status = 'confirmed';
          } else {
            appt.depositStatus = 'rejected';
            appt.depositVerifiedBy = user.id;
            appt.depositVerifiedAt = now.toISOString();
            appt.status = 'cancelled';
            appt.cancelledAt = now.toISOString();
            appt.cancelReason = String(body.reason || 'رفض العربون').slice(0, 200);
            booking.notifyWaitlistForSlot(state, appt, now);
          }
          return { ok: true, appointment: appt };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: approve ? 'DEPOSIT_VERIFIED' : 'DEPOSIT_REJECTED',
          entityType: 'appointment',
          entityId: id,
          reason: body.reason || '',
          after: { depositStatus: result.appointment.depositStatus, status: result.appointment.status },
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/queue/join') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => queue.joinQueue(state, {
          name: body.name,
          phone: body.phone || '',
          barberId: body.barberId === booking.ANY_BARBER ? booking.ANY_BARBER : Number(body.barberId),
          serviceId: Number(body.serviceId || 0),
          serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds.map(Number) : undefined,
          notes: body.notes || '',
          source: 'reception',
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      const adminQueueMatch = pathname.match(/^\/api\/admin\/queue\/(\d+)\/status$/);
      if (method === 'PATCH' && adminQueueMatch) {
        const id = Number(adminQueueMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => queue.changeQueueStatus(state, id, body.status, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const adminWaitMatch = pathname.match(/^\/api\/admin\/waitlist\/(\d+)\/status$/);
      if (method === 'POST' && adminWaitMatch) {
        const id = Number(adminWaitMatch[1]);
        const body = await readJsonBody(req);
        if (!['waiting', 'notified', 'booked', 'cancelled'].includes(body.status)) {
          sendJson(res, 400, validation.fail('STATUS'));
          return;
        }
        const result = db.mutate((state) => {
          const entry = state.waitlistEntries.find((w) => w.id === id);
          if (!entry) return validation.fail('NOT_FOUND');
          entry.status = body.status;
          if (body.status === 'notified') entry.notifiedAt = nowFn().toISOString();
          return { ok: true, entry };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/notifications/read') {
        const result = db.mutate((state) => {
          for (const n of state.notifications) {
            if (n.targetRole === 'admin') n.isRead = true;
          }
          return { ok: true };
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/services') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.saveService(state, {
          id: body.id ? Number(body.id) : null,
          name: body.name,
          durationMin: body.durationMin,
          pricePiasters: body.pricePiasters,
          isActive: body.isActive !== false,
        }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/barber-services') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.saveBarberServiceOverride(state, {
          barberId: Number(body.barberId),
          serviceId: Number(body.serviceId),
          durationMin: body.durationMin,
          pricePiasters: body.pricePiasters,
          isAvailable: body.isAvailable !== false,
        }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/barbers') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.saveBarber(state, {
          id: body.id ? Number(body.id) : null,
          name: body.name,
          specialty: body.specialty || '',
          bufferMin: body.bufferMin,
          payModel: body.payModel,
          commissionPct: body.commissionPct,
          productCommissionPct: body.productCommissionPct,
          fixedSalaryPiasters: body.fixedSalaryPiasters,
          chairRentPiasters: body.chairRentPiasters,
          chairRentPeriod: body.chairRentPeriod,
          isActive: body.isActive !== false,
        }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const barberHoursMatch = pathname.match(/^\/api\/admin\/barbers\/(\d+)\/hours$/);
      if (method === 'PUT' && barberHoursMatch) {
        const barberId = Number(barberHoursMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.saveBarberHours(state, barberId, body.week));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/barber-breaks') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.addBarberBreak(state, {
          barberId: Number(body.barberId),
          weekday: body.weekday === '' || body.weekday === undefined ? null : body.weekday,
          date: body.date || null,
          startMin: Number(body.startMin),
          endMin: Number(body.endMin),
          label: body.label || 'راحة',
        }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      const breakDelMatch = pathname.match(/^\/api\/admin\/barber-breaks\/(\d+)$/);
      if (method === 'DELETE' && breakDelMatch) {
        const id = Number(breakDelMatch[1]);
        const result = db.mutate((state) => admin.removeBarberBreak(state, id));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/days-off') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.addDayOff(state, {
          date: body.date,
          barberId: body.barberId ? Number(body.barberId) : null,
          reason: body.reason || '',
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      if (method === 'DELETE' && pathname === '/api/admin/days-off') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.removeDayOff(state, {
          date: body.date,
          barberId: body.barberId ? Number(body.barberId) : null,
        }));
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'PUT' && pathname === '/api/admin/hours') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => admin.saveHours(state, body.week));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'PUT' && pathname === '/api/admin/settings') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => {
          const name = validation.cleanName(body.name);
          const about = String(body.about || '').trim().slice(0, 200);
          const address = String(body.address || '').trim().slice(0, 140);
          const phone = validation.normalizePhone(body.phone || '');
          const slotStep = Number(body.slotStep) || 15;
          const maxDaysAhead = Number(body.maxDaysAhead) || 14;
          const bufferMin = body.bufferMin === undefined ? (state.salon.bufferMin || 0) : Number(body.bufferMin);
          const maxOpenBookingsPerPhone = body.maxOpenBookingsPerPhone === undefined
            ? (state.salon.maxOpenBookingsPerPhone || 2)
            : Number(body.maxOpenBookingsPerPhone);
          const cancelCutoffMin = body.cancelCutoffMin === undefined
            ? (state.salon.cancelCutoffMin ?? 60)
            : Number(body.cancelCutoffMin);
          const cancellationPolicy = body.cancellationPolicy === undefined
            ? (state.salon.cancellationPolicy || '')
            : String(body.cancellationPolicy || '').trim().slice(0, 400);
          const noShowDepositThreshold = body.noShowDepositThreshold === undefined
            ? (state.salon.noShowDepositThreshold ?? 2)
            : Number(body.noShowDepositThreshold);
          const requireDepositAlways = body.requireDepositAlways === undefined
            ? Boolean(state.salon.requireDepositAlways)
            : Boolean(body.requireDepositAlways);
          const depositType = body.depositType === 'fixed' ? 'fixed' : (body.depositType === 'percent' ? 'percent' : (state.salon.depositType || 'percent'));
          const depositValue = body.depositValue === undefined
            ? (state.salon.depositValue ?? 50)
            : Number(body.depositValue);
          const vodafoneCashNumber = body.vodafoneCashNumber === undefined
            ? (state.salon.vodafoneCashNumber || '')
            : validation.normalizePhone(body.vodafoneCashNumber || '');
          const instapayHandle = body.instapayHandle === undefined
            ? (state.salon.instapayHandle || '')
            : String(body.instapayHandle || '').trim().slice(0, 60);
          const loyaltyEnabled = body.loyaltyEnabled === undefined
            ? Boolean(state.salon.loyaltyEnabled)
            : Boolean(body.loyaltyEnabled);
          const loyaltyTargetVisits = body.loyaltyTargetVisits === undefined
            ? (state.salon.loyaltyTargetVisits ?? 10)
            : Number(body.loyaltyTargetVisits);
          const loyaltyRewardType = ['free_cheapest_service', 'percent_off', 'fixed_off'].includes(body.loyaltyRewardType)
            ? body.loyaltyRewardType
            : (state.salon.loyaltyRewardType || 'free_cheapest_service');
          const loyaltyRewardValue = body.loyaltyRewardValue === undefined
            ? (state.salon.loyaltyRewardValue ?? 0)
            : Number(body.loyaltyRewardValue);

          if (name.length < 2 || address.length < 3) return validation.fail('SALON_INFO');
          if (phone && !validation.isValidPhone(phone)) return validation.fail('PHONE');
          if (vodafoneCashNumber && !validation.isValidPhone(vodafoneCashNumber)) return validation.fail('PHONE');
          if (![5, 10, 15, 30].includes(slotStep) || !Number.isInteger(maxDaysAhead) || maxDaysAhead < 1 || maxDaysAhead > 60) {
            return validation.fail('NUMBER');
          }
          if (!Number.isInteger(bufferMin) || bufferMin < 0 || bufferMin > 60) return validation.fail('NUMBER');
          if (!Number.isInteger(maxOpenBookingsPerPhone) || maxOpenBookingsPerPhone < 1 || maxOpenBookingsPerPhone > 10) return validation.fail('NUMBER');
          if (!Number.isInteger(cancelCutoffMin) || cancelCutoffMin < 0 || cancelCutoffMin > 1440) return validation.fail('NUMBER');
          if (!Number.isInteger(noShowDepositThreshold) || noShowDepositThreshold < 0 || noShowDepositThreshold > 20) return validation.fail('NUMBER');
          if (!Number.isInteger(depositValue) || depositValue < 0 || (depositType === 'percent' && depositValue > 100)) return validation.fail('NUMBER');
          if (!Number.isInteger(loyaltyTargetVisits) || loyaltyTargetVisits < 2 || loyaltyTargetVisits > 50) return validation.fail('NUMBER');
          if (!Number.isInteger(loyaltyRewardValue) || loyaltyRewardValue < 0 || (loyaltyRewardType === 'percent_off' && loyaltyRewardValue > 100) || loyaltyRewardValue > 1000000) {
            return validation.fail('NUMBER');
          }

          state.salon = {
            ...state.salon,
            name,
            about,
            address,
            phone,
            slotStep,
            maxDaysAhead,
            bufferMin,
            maxOpenBookingsPerPhone,
            cancelCutoffMin,
            cancellationPolicy,
            noShowDepositThreshold,
            requireDepositAlways,
            depositType,
            depositValue,
            vodafoneCashNumber,
            instapayHandle,
            loyaltyEnabled,
            loyaltyTargetVisits,
            loyaltyRewardType,
            loyaltyRewardValue: loyaltyRewardType === 'free_cheapest_service' ? 0 : loyaltyRewardValue,
          };
          return { ok: true, salon: state.salon };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/products') {
        const body = await readJsonBody(req);
        const beforeProd = body.id ? db.readState().products.find((p) => p.id === Number(body.id)) : null;
        const result = db.mutate((state) => shop.saveProduct(state, {
          id: body.id ? Number(body.id) : null,
          name: body.name,
          pricePiasters: body.pricePiasters,
          costPiasters: body.costPiasters,
          stock: body.stock,
          minStock: body.minStock,
          isActive: body.isActive !== false,
        }));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        if (beforeProd) {
          db.recordAuditLog({
            actor: user,
            action: 'PRODUCT_UPDATED',
            entityType: 'product',
            entityId: beforeProd.id,
            before: beforeProd,
            after: body,
          });
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/stock/purchase') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.addStockPurchase(state, {
          productId: Number(body.productId),
          qty: body.qty,
          unitCostPiasters: body.unitCostPiasters,
          supplier: body.supplier || '',
          note: body.note || '',
          recordExpense: Boolean(body.recordExpense),
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        if (!result.deduplicated) {
          db.recordAuditLog({
            actor: user,
            action: 'STOCK_PURCHASE',
            entityType: 'stock_movement',
            entityId: result.movement.id,
            after: result.movement,
          });
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/stock/adjust') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.adjustStock(state, {
          productId: Number(body.productId),
          delta: body.delta,
          movementType: body.movementType || 'adjustment',
          note: body.note || '',
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        if (!result.deduplicated) {
          db.recordAuditLog({
            actor: user,
            action: 'STOCK_ADJUSTED',
            entityType: 'stock_movement',
            entityId: result.movement.id,
            reason: body.note || '',
            after: result.movement,
          });
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/sales') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.createSale(state, {
          appointmentId: body.appointmentId ? Number(body.appointmentId) : null,
          queueEntryId: body.queueEntryId ? Number(body.queueEntryId) : null,
          barberId: body.barberId ? Number(body.barberId) : null,
          customerName: body.customerName || '',
          phone: body.phone || '',
          services: Array.isArray(body.services) ? body.services : [],
          products: Array.isArray(body.products) ? body.products : [],
          discountPiasters: body.discountPiasters,
          loyaltyDiscountPiasters: body.loyaltyDiscountPiasters,
          redeemLoyalty: Boolean(body.redeemLoyalty),
          tipPiasters: body.tipPiasters,
          payment: body.payment,
          payments: body.payments,
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      const saleVoidMatch = pathname.match(/^\/api\/admin\/sales\/(\d+)(?:\/void)?$/);
      if ((method === 'DELETE' || method === 'POST') && saleVoidMatch) {
        const id = Number(saleVoidMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const result = db.mutate((state) => shop.voidSale(state, id, {
          reason: body.reason || parsedUrl.searchParams.get('reason') || '',
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'SALE_VOIDED',
          entityType: 'sale',
          entityId: id,
          reason: result.sale.voidReason,
          after: { isVoided: true, totalPiasters: result.sale.totalPiasters },
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/expenses') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.addExpense(state, {
          title: body.title,
          category: body.category,
          amountPiasters: body.amountPiasters,
          date: body.date,
          paidFromDrawer: body.paidFromDrawer !== false,
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      const expenseVoidMatch = pathname.match(/^\/api\/admin\/expenses\/(\d+)(?:\/void)?$/);
      if ((method === 'DELETE' || method === 'POST') && expenseVoidMatch) {
        const id = Number(expenseVoidMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const result = db.mutate((state) => shop.voidExpense(state, id, {
          reason: body.reason || parsedUrl.searchParams.get('reason') || '',
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'EXPENSE_VOIDED',
          entityType: 'expense',
          entityId: id,
          reason: result.expense.voidReason,
          after: { isVoided: true, amountPiasters: result.expense.amountPiasters },
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/barber-ledger') {
        const body = await readJsonBody(req);
        const result = db.mutate((state) => shop.addBarberLedgerEntry(state, {
          barberId: Number(body.barberId),
          entryType: body.entryType,
          amountPiasters: body.amountPiasters,
          date: body.date,
          paidFromDrawer: body.paidFromDrawer !== false,
          note: body.note || '',
          idempotencyKey: body.idempotencyKey || req.headers['x-idempotency-key'] || null,
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        if (!result.deduplicated) {
          db.recordAuditLog({
            actor: user,
            action: 'LEDGER_ADDED',
            entityType: 'barber_ledger',
            entityId: result.entry.id,
            reason: result.entry.note,
            after: result.entry,
          });
        }
        broadcast('sync');
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }

      const ledgerVoidMatch = pathname.match(/^\/api\/admin\/barber-ledger\/(\d+)(?:\/void)?$/);
      if ((method === 'DELETE' || method === 'POST') && ledgerVoidMatch) {
        const id = Number(ledgerVoidMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const result = db.mutate((state) => shop.voidBarberLedgerEntry(state, id, {
          reason: body.reason || parsedUrl.searchParams.get('reason') || '',
          actorId: user.id,
        }, nowFn()));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'LEDGER_VOIDED',
          entityType: 'barber_ledger',
          entityId: id,
          reason: result.entry.voidReason,
          after: { isVoided: true, amountPiasters: result.entry.amountPiasters },
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const stmtMatch = pathname.match(/^\/api\/admin\/barbers\/(\d+)\/statement$/);
      if (method === 'GET' && stmtMatch) {
        const barberId = Number(stmtMatch[1]);
        const state = db.readState();
        const today = booking.currentBusinessDate(state, nowFn());
        const from = parsedUrl.searchParams.get('from') || time.addDays(today, -29);
        const to = parsedUrl.searchParams.get('to') || today;
        const statement = shop.barberStatement(state, barberId, from, to);
        if (!statement) {
          sendJson(res, 404, validation.fail('BARBER'));
          return;
        }
        sendJson(res, 200, { ok: true, from, to, statement });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/drawer/open') {
        const body = await readJsonBody(req);
        const now = nowFn();
        const result = db.mutate((state) => {
          const bDate = body.businessDate && time.isValidDateKey(body.businessDate)
            ? body.businessDate
            : booking.currentBusinessDate(state, now);
          return shop.openCashDrawer(state, {
            businessDate: bDate,
            openingBalancePiasters: body.openingBalancePiasters,
            notes: body.notes || '',
            actor: user,
          }, now);
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'DRAWER_OPENED',
          entityType: 'cash_drawer',
          entityId: result.drawer.id,
          after: result.drawer,
        });
        broadcast('sync');
        sendJson(res, 201, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/drawer/close') {
        const body = await readJsonBody(req);
        const now = nowFn();
        const result = db.mutate((state) => {
          const bDate = body.businessDate && time.isValidDateKey(body.businessDate)
            ? body.businessDate
            : booking.currentBusinessDate(state, now);
          return shop.closeCashDrawer(state, {
            businessDate: bDate,
            actualCashPiasters: body.actualCashPiasters,
            notes: body.notes || '',
            actor: user,
          }, now);
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'DRAWER_CLOSED',
          entityType: 'cash_drawer',
          entityId: result.drawer.id,
          after: result.drawer,
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/audit-logs') {
        const limit = Number(parsedUrl.searchParams.get('limit')) || 100;
        sendJson(res, 200, { ok: true, logs: db.listAuditLogs(limit) });
        return;
      }

      const adminReqMatch = pathname.match(/^\/api\/admin\/requests\/(\d+)\/answer$/);
      if (method === 'POST' && adminReqMatch) {
        const id = Number(adminReqMatch[1]);
        const body = await readJsonBody(req);
        const result = db.mutate((state) => requests.answerRequest(state, id, Boolean(body.accept), nowFn(), body.replyNote || ''));
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/reports') {
        const state = db.readState();
        const today = booking.currentBusinessDate(state, nowFn());
        const from = parsedUrl.searchParams.get('from') || today;
        const to = parsedUrl.searchParams.get('to') || today;
        const report = shop.report(state, from, to);
        sendJson(res, 200, { ok: true, from, to, report });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/customers') {
        const state = db.readState();
        sendJson(res, 200, { ok: true, customers: shop.customers(state) });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/users') {
        const body = await readJsonBody(req);
        const result = db.saveUserAccount({
          id: body.id ? Number(body.id) : null,
          username: body.username,
          displayName: body.displayName,
          role: body.role,
          barberId: body.barberId,
          password: body.password || '',
          isActive: body.isActive !== false,
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), validation.fail(result.error));
          return;
        }
        sendJson(res, 200, { ok: true, users: db.listUsers() });
        return;
      }

      const reviewBarberMatch = pathname.match(/^\/api\/admin\/barbers\/(\d+)\/review$/);
      if (method === 'POST' && reviewBarberMatch) {
        const targetUserId = Number(reviewBarberMatch[1]);
        const body = await readJsonBody(req);
        const result = db.reviewBarberRegistration(user, targetUserId, {
          approve: Boolean(body.approve),
          barberId: body.barberId ? Number(body.barberId) : null,
          barberName: body.barberName || '',
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        broadcast('sync');
        sendJson(res, 200, { ok: true, users: db.listUsers() });
        return;
      }

      const resetPwMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
      if (method === 'POST' && resetPwMatch) {
        const targetUserId = Number(resetPwMatch[1]);
        const body = await readJsonBody(req);
        const result = db.resetUserPassword(user, targetUserId, body.newPassword || '');
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        sendJson(res, 200, { ok: true, users: db.listUsers() });
        return;
      }

      const toggleStatusMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/status$/);
      if (method === 'POST' && toggleStatusMatch) {
        const targetUserId = Number(toggleStatusMatch[1]);
        const body = await readJsonBody(req);
        const result = db.toggleUserActive(user, targetUserId, {
          isActive: Boolean(body.isActive),
          reason: body.reason || '',
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        sendJson(res, 200, { ok: true, users: db.listUsers() });
        return;
      }

      const photoReviewMatch = pathname.match(/^\/api\/admin\/barber-photos\/(\d+)\/review$/);
      if (method === 'POST' && photoReviewMatch) {
        const photoId = Number(photoReviewMatch[1]);
        const body = await readJsonBody(req);
        const nextStatus = body.status === 'rejected' || body.approve === false ? 'rejected' : 'approved';
        const reviewNote = String(body.reviewNote || '').trim().slice(0, 120);
        let beforeSnap = null;
        const result = db.mutate((state) => {
          const photo = state.barberPhotos.find((p) => p.id === photoId);
          if (!photo) return validation.fail('NOT_FOUND');
          beforeSnap = { ...photo };
          photo.status = nextStatus;
          photo.reviewedBy = user.id;
          photo.reviewNote = reviewNote;
          photo.reviewedAt = nowFn().toISOString();
          return { ok: true, photo };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'BARBER_PHOTO_REVIEWED',
          entityType: 'barber_photo',
          entityId: photoId,
          reason: reviewNote,
          before: beforeSnap,
          after: result.photo,
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }

      const reviewVisMatch = pathname.match(/^\/api\/admin\/reviews\/(\d+)\/visibility$/);
      if (method === 'POST' && reviewVisMatch) {
        const reviewId = Number(reviewVisMatch[1]);
        const body = await readJsonBody(req);
        let beforeSnap = null;
        const result = db.mutate((state) => {
          const rev = state.reviews.find((r) => r.id === reviewId);
          if (!rev) return validation.fail('NOT_FOUND');
          beforeSnap = { ...rev };
          rev.isVisible = Boolean(body.isVisible);
          return { ok: true, review: rev };
        });
        if (!result.ok) {
          sendJson(res, statusFor(result.error), result);
          return;
        }
        db.recordAuditLog({
          actor: user,
          action: 'REVIEW_VISIBILITY_CHANGED',
          entityType: 'review',
          entityId: reviewId,
          before: beforeSnap,
          after: result.review,
        });
        broadcast('sync');
        sendJson(res, 200, result);
        return;
      }
    }

    if (method === 'GET' && pathname.startsWith('/uploads/')) {
      const filename = pathname.slice('/uploads/'.length);
      if (!/^[a-f0-9]{32}\.(jpg|png|webp)$/.test(filename)) {
        sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
        return;
      }
      const filePath = safeResolve(uploadsDir, filename);
      if (!filePath) {
        sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
        return;
      }
      sendFile(res, filePath);
      return;
    }

    if (method === 'GET' && pathname.startsWith('/logic/')) {
      const filePath = safeResolve(logicDir, pathname.slice('/logic/'.length));
      if (filePath) {
        sendFile(res, filePath);
        return;
      }
    }

    if (method === 'GET') {
      const target = pathname === '/' ? 'index.html' : pathname.slice(1);
      const filePath = safeResolve(publicDir, target);
      if (filePath) {
        sendFile(res, filePath);
        return;
      }
      if (!pathname.startsWith('/api/')) {
        const fallback = safeResolve(publicDir, 'index.html');
        if (fallback) {
          sendFile(res, fallback);
          return;
        }
      }
    }

    sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: 'المسار غير موجود.' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (error) {
      if (!res.headersSent) {
        const code = error.statusCode || 500;
        const msg = code === 413 ? 'حجم الطلب كبير جداً.' : code === 400 ? 'بيانات الطلب غير صالحة.' : 'حصل خطأ في السيرفر.';
        sendJson(res, code, { ok: false, error: error.message || 'SERVER_ERROR', message: msg });
      }
    }
  });

  return {
    server,
    get db() { return db; },
    broadcast,
    runDailyBackupIfNeeded,
    performRestore,
    close: () => new Promise((resolve) => {
      if (autoBackupTimer) clearInterval(autoBackupTimer);
      for (const client of sseClients) {
        try { client.end(); } catch {}
      }
      sseClients.clear();
      server.close(() => {
        db.close();
        resolve();
      });
    }),
  };
}

module.exports = { createApp };
