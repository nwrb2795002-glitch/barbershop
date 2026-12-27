const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const time = require('../src/logic/time');
const backup = require('../src/backup');

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function setupPayload() {
  return {
    salon: {
      name: 'صالون المعلّم',
      about: 'حلاقة رجالي',
      address: '12 شارع الجمهورية',
      phone: '01000000000',
      slotStep: 15,
      maxDaysAhead: 14,
      maxOpenBookingsPerPhone: 5,
    },
    admin: {
      displayName: 'صاحب الصالون',
      username: 'owner',
      password: 'OwnerPassword123',
      alsoBarber: false,
    },
    services: [
      { name: 'قص شعر', durationMin: 30, pricePiasters: 10000 },
      { name: 'تهذيب دقن', durationMin: 15, pricePiasters: 5000 },
    ],
    barbers: [
      { name: 'حسن', specialty: 'كلاسيك' },
      { name: 'محمود', specialty: 'تدريج' },
    ],
    workingHours: Array.from({ length: 7 }, (_, d) => ({
      isClosed: d === 1,
      open: 12 * 60,
      close: 24 * 60,
    })),
  };
}

async function startTestApp(fixedTime = time.fromCairo('2026-12-24', 13, 0)) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p6-'));
  const dbPath = path.join(tempDir, 'salon.db');
  const uploadsDir = path.join(tempDir, 'uploads');
  const backupsDir = path.join(tempDir, 'backups');
  const app = createApp({
    dbPath,
    uploadsDir,
    backupsDir,
    now: () => fixedTime,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  async function api(route, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.cookie) headers.Cookie = opts.cookie;
    let body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}${route}`, { method: opts.method || 'GET', headers, body });
    const setCookie = res.headers.get('set-cookie');
    const cookie = setCookie ? setCookie.split(';')[0] : opts.cookie || '';
    const data = await res.json().catch(() => ({}));
    return { status: res.status, cookie, data, res };
  }

  return {
    tempDir,
    dbPath,
    uploadsDir,
    backupsDir,
    baseUrl,
    app,
    api,
    async cleanup() {
      await app.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('Phase 6: Extended reports & manager overview compute topServices, peakHours, noShowRatePct, and returningCustomers', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    assert.equal(setupRes.status, 201);
    const adminCookie = setupRes.cookie;

    // Low stock product alert
    await ctx.api('/api/admin/products', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'واكس شعر', pricePiasters: 12000, costPiasters: 7000, stock: 2, minStock: 5, isActive: true },
    });

    // Two bookings for returning customer (01011112222) and one no-show (01033334444)
    const b1 = await ctx.api('/api/bookings', {
      method: 'POST',
      body: { name: 'طارق نصر', phone: '01011112222', barberId: 1, serviceIds: [1, 2], date: '2026-12-24', start: 14 * 60 },
    });
    assert.equal(b1.status, 201);
    await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: { appointmentId: b1.data.appointment.id, barberId: 1, payment: 'cash' },
    });

    const b2 = await ctx.api('/api/bookings', {
      method: 'POST',
      body: { name: 'طارق نصر', phone: '01011112222', barberId: 1, serviceIds: [1], date: '2026-12-24', start: 15 * 60 },
    });
    assert.equal(b2.status, 201);
    await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: { appointmentId: b2.data.appointment.id, barberId: 1, payment: 'cash' },
    });

    const bNoShow = await ctx.api('/api/bookings', {
      method: 'POST',
      body: { name: 'وائل غائب', phone: '01033334444', barberId: 2, serviceIds: [2], date: '2026-12-24', start: 15 * 60 },
    });
    assert.equal(bNoShow.status, 201);
    await ctx.api(`/api/admin/appointments/${bNoShow.data.appointment.id}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'no_show' },
    });

    // Walk-in queue entry active today
    const q1 = await ctx.api('/api/queue/join', {
      method: 'POST',
      body: { name: 'كريم طابور', phone: '01055556666', barberId: 2, serviceIds: [1] },
    });
    assert.equal(q1.status, 201);

    const overviewRes = await ctx.api('/api/admin/overview', { cookie: adminCookie });
    assert.equal(overviewRes.status, 200);
    const ov = overviewRes.data.overview;
    assert.equal(ov.todayIncomePiasters, 25000);
    assert.equal(ov.todayBookedCount, 2);
    assert.equal(ov.queueActiveCount, 1);
    assert.equal(ov.todayNoShowCount, 1);
    assert.equal(ov.lowStockCount, 1);

    const repRes = await ctx.api('/api/admin/reports?from=2026-12-24&to=2026-12-24', { cookie: adminCookie });
    assert.equal(repRes.status, 200);
    const rep = repRes.data.report;
    assert.equal(rep.topServices[0].name, 'قص شعر');
    assert.equal(rep.topServices[0].count, 2);
    assert.equal(rep.noShowRatePct, 33.3); // 1 no_show out of (2 done + 1 no_show)
    assert.equal(rep.returningCustomers.returningCustomersCount, 1);
    assert.equal(rep.returningCustomers.rangeCustomersCount, 2); // 01011112222 (active) and 01055556666 (queue active)
    assert.equal(rep.returningCustomers.returningRatePct, 50);
    assert.ok(rep.peakHours.some((h) => h.hour === 15 && h.count === 1));
  } finally {
    await ctx.cleanup();
  }
});

test('Phase 6: Cross-machine backup & restore preserves SQLite data and uploaded photos cleanly, and rejects corrupt archives', async () => {
  const machineA = await startTestApp();
  const machineB = await startTestApp();
  try {
    // Machine A: setup, create barber account, upload approved photo, create sale
    const setupA = await machineA.api('/api/setup', { method: 'POST', body: setupPayload() });
    assert.equal(setupA.status, 201);
    const adminCookieA = setupA.cookie;

    await machineA.api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookieA,
      body: { username: 'hassan', displayName: 'حسن', role: 'barber', barberId: 1, password: 'BarberPassword1' },
    });
    const loginBarberA = await machineA.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'hassan', password: 'BarberPassword1' },
    });
    const photoRes = await machineA.api('/api/barber/photos', {
      method: 'POST',
      cookie: loginBarberA.cookie,
      body: { photoData: TINY_PNG_DATA_URL, caption: 'قصة محفوظة في الباك اب' },
    });
    assert.equal(photoRes.status, 201);
    await machineA.api(`/api/admin/barber-photos/${photoRes.data.photo.id}/review`, {
      method: 'POST',
      cookie: adminCookieA,
      body: { status: 'approved' },
    });

    await machineA.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookieA,
      body: { barberId: 1, customerName: 'عميل النسخ', phone: '01077778888', services: [[1, 1]], payment: 'cash' },
    });

    // Trigger daily backup & verify list
    const dailyRes = await machineA.app.runDailyBackupIfNeeded();
    assert.ok(dailyRes?.ok);
    const listRes = await machineA.api('/api/admin/backups', { cookie: adminCookieA });
    assert.equal(listRes.data.backups.length, 1);

    // Download full ZIP archive
    const dlRes = await fetch(`${machineA.baseUrl}/api/admin/backups/download`, {
      headers: { Cookie: adminCookieA },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'application/zip');
    const zipBuffer = Buffer.from(await dlRes.arrayBuffer());

    // Machine B is fresh (unconfigured): reject corrupt ZIP first
    const badRestore = await machineB.api('/api/setup/restore', {
      method: 'POST',
      body: { archiveBase64: Buffer.from('not-a-valid-zip').toString('base64') },
    });
    assert.equal(badRestore.status, 400);
    assert.equal(badRestore.data.error, 'BACKUP_INVALID');

    // Machine B restores Machine A archive before setup
    const okRestore = await machineB.api('/api/setup/restore', {
      method: 'POST',
      body: { archiveBase64: zipBuffer.toString('base64') },
    });
    assert.equal(okRestore.status, 200);
    assert.equal(okRestore.data.restoredUploads, 1);

    // Setup restore is now locked once setupCompleted is true on Machine B
    const lockedRestore = await machineB.api('/api/setup/restore', {
      method: 'POST',
      body: { archiveBase64: zipBuffer.toString('base64') },
    });
    assert.equal(lockedRestore.status, 409);

    // Verify restored public data & image binary on Machine B
    const pubB = await machineB.api('/api/public');
    assert.equal(pubB.data.setupCompleted, true);
    assert.equal(pubB.data.data.barberPhotos.length, 1);
    const photoFetchB = await fetch(`${machineB.baseUrl}${photoRes.data.photo.photoPath}`);
    assert.equal(photoFetchB.status, 200);
    assert.equal(photoFetchB.headers.get('content-type'), 'image/png');

    // Verify admin login works on Machine B and restored financial data matches
    const loginAdminB = await machineB.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'OwnerPassword123' },
    });
    assert.equal(loginAdminB.status, 200);
    const ovB = await machineB.api('/api/admin/overview', { cookie: loginAdminB.cookie });
    assert.equal(ovB.data.overview.todayIncomePiasters, 10000);
  } finally {
    await machineA.cleanup();
    await machineB.cleanup();
  }
});

test('Phase 6: Security & PWA assets — server rejects cross-barber access and serves manifest/service-worker', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    await ctx.api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'hassan', displayName: 'حسن', role: 'barber', barberId: 1, password: 'BarberPassword1' },
    });
    await ctx.api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'mahmoud', displayName: 'محمود', role: 'barber', barberId: 2, password: 'BarberPassword2' },
    });

    // Booking & queue entry belonging to Barber 2
    const b2Appt = await ctx.api('/api/bookings', {
      method: 'POST',
      body: { name: 'عميل محمود', phone: '01088889999', barberId: 2, serviceIds: [1], date: '2026-12-25', start: 14 * 60 },
    });
    assert.equal(b2Appt.status, 201);
    const b2Queue = await ctx.api('/api/queue/join', {
      method: 'POST',
      body: { name: 'طابور محمود', barberId: 2, serviceIds: [1] },
    });
    assert.equal(b2Queue.status, 201);

    // Log in as Barber 1
    const loginB1 = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'hassan', password: 'BarberPassword1' },
    });
    const b1Cookie = loginB1.cookie;

    // Barber 1 requesting Barber 2 dashboard receives ONLY Barber 1 data (server enforces user.barberId)
    const dashRes = await ctx.api('/api/barber/dashboard?barberId=2&date=2026-12-25', { cookie: b1Cookie });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.barber.id, 1);
    assert.equal(dashRes.data.appointments.length, 0);

    // Barber 1 attempting to mutate Barber 2 booking/queue/reschedule or access admin/cashier is rejected with 403
    const mutAppt = await ctx.api(`/api/barber/appointments/${b2Appt.data.appointment.id}/status`, {
      method: 'PATCH',
      cookie: b1Cookie,
      body: { status: 'done' },
    });
    assert.equal(mutAppt.status, 403);

    const mutQueue = await ctx.api(`/api/barber/queue/${b2Queue.data.entry.id}/status`, {
      method: 'PATCH',
      cookie: b1Cookie,
      body: { status: 'done' },
    });
    assert.equal(mutQueue.status, 403);

    const adminAttempt = await ctx.api('/api/admin/overview', { cookie: b1Cookie });
    assert.equal(adminAttempt.status, 403);

    const cashierAttempt = await ctx.api('/api/cashier/state', { cookie: b1Cookie });
    assert.equal(cashierAttempt.status, 403);

    // Verify PWA files are served cleanly with expected content-type
    const mfRes = await fetch(`${ctx.baseUrl}/manifest.webmanifest`);
    assert.equal(mfRes.status, 200);
    assert.match(mfRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifest = await mfRes.json();
    assert.equal(manifest.dir, 'rtl');

    const swRes = await fetch(`${ctx.baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('content-type') || '', /javascript/);
  } finally {
    await ctx.cleanup();
  }
});

test('Phase 6: Zip backup pruning keeps only configured count of daily archives', async () => {
  const ctx = await startTestApp();
  try {
    await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    for (let d = 1; d <= 5; d += 1) {
      await backup.saveBackupToDisk({
        sqlite: ctx.app.db.sqlite,
        uploadsDir: ctx.uploadsDir,
        backupsDir: ctx.backupsDir,
        dateKey: `2026-12-0${d}`,
        salonName: 'صالون المعلّم',
        tag: 'daily',
        keepDaily: 3,
      });
    }
    const files = backup.listBackups(ctx.backupsDir);
    assert.equal(files.length, 3);
    assert.ok(files.some((f) => f.filename.includes('2026-12-05')));
    assert.ok(!files.some((f) => f.filename.includes('2026-12-01')));
  } finally {
    await ctx.cleanup();
  }
});
