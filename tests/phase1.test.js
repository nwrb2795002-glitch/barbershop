const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const auth = require('../src/auth');
const time = require('../src/logic/time');

function setupPayload(overrides = {}) {
  return {
    salon: {
      name: 'صالون النخبة',
      about: 'عناية كاملة',
      address: 'المعادي، القاهرة',
      phone: '01012345678',
      slotStep: 15,
      maxDaysAhead: 14,
      maxOpenBookingsPerPhone: 2,
    },
    admin: {
      displayName: 'المعلّم علي',
      username: 'alimoallem',
      phone: '01099998888',
      password: 'StrongPassword123',
      alsoBarber: true,
      barberSpecialty: 'كلاسيك',
    },
    services: [
      { name: 'قص شعر', durationMin: 30, pricePiasters: 10000 },
    ],
    barbers: [
      { name: 'حسن', specialty: 'تدريج' },
    ],
    workingHours: Array.from({ length: 7 }, (_, d) => ({
      isClosed: d === 1,
      open: 12 * 60,
      close: 26 * 60, // مفتوح لحد 2 ص بعد نص الليل
    })),
    ...overrides,
  };
}

test('المرحلة 1: إصلاح باج تعديل الحلاق (ON CONFLICT DO UPDATE يحفظ حساب المستخدم والإجازات)', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p1-barber-'));
  const dbPath = path.join(tempDir, 'salon.db');
  const uploadsDir = path.join(tempDir, 'uploads');
  const db = createDatabase(dbPath, uploadsDir);

  try {
    const setupRes = db.completeSetup(setupPayload({
      admin: {
        displayName: 'المدير',
        username: 'admin1',
        password: 'StrongPassword123',
        alsoBarber: false,
      },
      barbers: [
        { name: 'حسن', specialty: 'كلاسيك' },
        { name: 'محمود', specialty: 'دقن' },
      ],
    }));
    assert.ok(setupRes.ok);

    // ربط حساب حلاق وإضافة إجازة له وإجازة عامة
    assert.ok(db.saveUserAccount({
      username: 'hassan',
      displayName: 'حسن',
      role: 'barber',
      barberId: 1,
      password: 'BarberPassword123',
    }).ok);

    const friday = '2026-12-25';
    const saturday = '2026-12-26';
    const now = time.fromCairo('2026-12-24', 12, 0);
    const adminLogic = require('../src/logic/admin');

    assert.ok(db.mutate((s) => adminLogic.addDayOff(s, { date: friday, barberId: 1, reason: 'ظرف عائلي' }, now)).ok);
    assert.ok(db.mutate((s) => adminLogic.addDayOff(s, { date: saturday, barberId: null, reason: 'عيد' }, now)).ok);

    // تعديل بيانات الحلاق رقم 1
    const editRes = db.mutate((s) => adminLogic.saveBarber(s, {
      id: 1,
      name: 'حسن المعدّل',
      specialty: 'استايل حديث',
      isActive: true,
    }));
    assert.ok(editRes.ok);

    // التأكد أن ربط الحساب في users لم ينفك وأن إجازة الحلاق لم تُحذف
    const userRow = db.sqlite.prepare("SELECT barber_id FROM users WHERE username = 'hassan'").get();
    assert.equal(userRow.barber_id, 1);

    const state = db.readState();
    assert.equal(state.barbers.find((b) => b.id === 1).name, 'حسن المعدّل');
    assert.equal(state.daysOff.length, 2);
    assert.ok(state.daysOff.some((o) => o.date === friday && o.barberId === 1 && o.reason === 'ظرف عائلي'));
    assert.ok(state.daysOff.some((o) => o.date === saturday && o.barberId === null));
  } finally {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('المرحلة 1: migration مرقم من داتابيز قديمة يحافظ على كل البيانات ويحول الفلوس لقروش', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p1-mig-'));
  const dbPath = path.join(tempDir, 'legacy.db');
  const uploadsDir = path.join(tempDir, 'uploads');

  // إنشاء داتابيز قديمة بنفس بنية النسخة التجريبية
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      about TEXT NOT NULL,
      address TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      slot_step INTEGER NOT NULL DEFAULT 15,
      max_days_ahead INTEGER NOT NULL DEFAULT 14
    );
    CREATE TABLE barbers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      specialty TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'barber')),
      barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
      password_hash TEXT NOT NULL,
      is_default_password INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE services (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      duration_min INTEGER NOT NULL,
      price REAL NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE working_hours (
      weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
      is_closed INTEGER NOT NULL DEFAULT 0,
      open_min INTEGER NOT NULL,
      close_min INTEGER NOT NULL
    );
    CREATE TABLE days_off (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      barber_id INTEGER REFERENCES barbers(id) ON DELETE CASCADE,
      reason TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      duration_min INTEGER NOT NULL,
      price REAL NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'online',
      status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'done', 'cancelled', 'no_show')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE requests (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      date TEXT NOT NULL,
      start_min INTEGER NOT NULL,
      details TEXT NOT NULL,
      offered_price REAL NOT NULL,
      photo_path TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
      reply_note TEXT NOT NULL DEFAULT '',
      appointment_id INTEGER REFERENCES appointments(id),
      booking_code TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      price REAL NOT NULL,
      cost REAL NOT NULL,
      stock INTEGER NOT NULL,
      min_stock INTEGER NOT NULL DEFAULT 3,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE sales (
      id INTEGER PRIMARY KEY,
      date TEXT NOT NULL,
      appointment_id INTEGER UNIQUE REFERENCES appointments(id),
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      customer_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      discount REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      payment TEXT NOT NULL CHECK (payment IN ('cash', 'card', 'wallet')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL CHECK (item_type IN ('service', 'product')),
      item_id INTEGER NOT NULL,
      item_name TEXT NOT NULL,
      qty INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL
    );
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY,
      date TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'عام',
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const nowIso = '2026-12-20T10:00:00.000Z';
  legacy.prepare("INSERT INTO settings (id, name, about, address, phone, slot_step, max_days_ahead) VALUES (1, 'صالون قديم', 'وصف', 'طنطا', '01000000000', 15, 14)").run();
  legacy.prepare("INSERT INTO barbers (id, name, specialty, is_active) VALUES (1, 'حسن', 'قص', 1)").run();
  legacy.prepare("INSERT INTO users (username, display_name, role, barber_id, password_hash, is_default_password, is_active, created_at) VALUES ('admin', 'المدير', 'admin', NULL, ?, 0, 1, ?)").run(auth.hashPassword('LegacyPass123'), nowIso);
  legacy.prepare("INSERT INTO users (username, display_name, role, barber_id, password_hash, is_default_password, is_active, created_at) VALUES ('hassan', 'حسن', 'barber', 1, ?, 0, 1, ?)").run(auth.hashPassword('LegacyPass123'), nowIso);
  legacy.prepare("INSERT INTO services (id, name, duration_min, price, is_active) VALUES (1, 'قص شعر', 30, 100.5, 1)").run();
  for (let d = 0; d < 7; d += 1) {
    legacy.prepare('INSERT INTO working_hours (weekday, is_closed, open_min, close_min) VALUES (?, 0, 720, 1440)').run(d);
  }
  legacy.prepare("INSERT INTO days_off (date, barber_id, reason) VALUES ('2026-12-29', 1, 'إجازة')").run();
  legacy.prepare("INSERT INTO appointments (id, code, customer_name, phone, barber_id, service_id, date, start_min, duration_min, price, notes, source, status, created_at) VALUES (1, '555666', 'أحمد', '01012345678', 1, 1, '2026-12-20', 840, 30, 100.5, '', 'online', 'done', ?)").run(nowIso);
  legacy.prepare("INSERT INTO requests (id, code, customer_name, phone, barber_id, service_id, date, start_min, details, offered_price, created_at) VALUES (1, '777888', 'ياسر', '01022223333', 1, 1, '2026-12-25', 900, 'تدريج خاص', 135.25, ?)").run(nowIso);
  legacy.prepare("INSERT INTO products (id, name, price, cost, stock, min_stock, is_active) VALUES (1, 'كريم', 75.5, 40.25, 5, 2, 1)").run();
  legacy.prepare("INSERT INTO sales (id, date, appointment_id, barber_id, customer_name, phone, discount, total, payment, created_at) VALUES (1, '2026-12-20', 1, 1, 'أحمد', '01012345678', 10.5, 165.5, 'cash', ?)").run(nowIso);
  legacy.prepare("INSERT INTO sale_items (sale_id, item_type, item_id, item_name, qty, unit_price, unit_cost) VALUES (1, 'service', 1, 'قص شعر', 1, 100.5, 0)").run();
  legacy.prepare("INSERT INTO sale_items (sale_id, item_type, item_id, item_name, qty, unit_price, unit_cost) VALUES (1, 'product', 1, 'كريم', 1, 75.5, 40.25)").run();
  legacy.prepare("INSERT INTO expenses (id, date, category, title, amount, created_at) VALUES (1, '2026-12-20', 'عام', 'شاي وقهوة', 32.75, ?)").run(nowIso);
  legacy.close();

  const migrated = createDatabase(dbPath, uploadsDir);
  try {
    assert.equal(migrated.isSetupCompleted(), true);
    const migrations = migrated.sqlite.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
    assert.equal(migrations[0].version, 1);

    const state = migrated.readState();
    assert.equal(state.salon.name, 'صالون قديم');
    assert.equal(state.services[0].pricePiasters, 10050);
    assert.equal(state.appointments[0].pricePiasters, 10050);
    assert.equal(state.requests[0].pricePiasters, 13525);
    assert.equal(state.products[0].pricePiasters, 7550);
    assert.equal(state.products[0].costPiasters, 4025);
    assert.equal(state.sales[0].discountPiasters, 1050);
    assert.equal(state.sales[0].totalPiasters, 16550);
    assert.equal(state.sales[0].lines[1].costPiasters, 4025);
    assert.equal(state.expenses[0].amountPiasters, 3275);
    assert.equal(state.daysOff[0].barberId, 1);
    assert.equal(migrated.listUsers().length, 2);
  } finally {
    migrated.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('المرحلة 1: rate limiting، القفل المؤقت، Secure cookie في production، والمدير يشتغل حلاق', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p1-app-'));
  let now = time.fromCairo('2026-12-24', 13, 0);
  const app = createApp({
    dbPath: path.join(tempDir, 'salon.db'),
    uploadsDir: path.join(tempDir, 'uploads'),
    now: () => now,
    isProduction: true,
    trustProxy: true,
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
    const json = await res.json().catch(() => null);
    return { status: res.status, setCookie, headers: res.headers, json };
  }

  try {
    // معالج الإعداد بالمدير كحلاق أيضاً + التحقق من وجود كوكي Secure في production
    const setupRes = await api('/api/setup', { method: 'POST', body: setupPayload() });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.json.user.role, 'admin');
    assert.ok(setupRes.json.user.barberId > 0);
    assert.match(setupRes.setCookie, /;\s*HttpOnly/i);
    assert.match(setupRes.setCookie, /;\s*Secure/i);

    const cookie = setupRes.setCookie.split(';')[0];

    // المدير يقدر يفتح لوحة الحلاق بحسابه المرتبط
    const barberDash = await api('/api/barber/dashboard', { cookie });
    assert.equal(barberDash.status, 200);
    assert.equal(barberDash.json.barber.id, setupRes.json.user.barberId);

    // 5 محاولات دخول غلط تقفل الحساب مؤقتاً بـ 429
    for (let i = 0; i < 5; i += 1) {
      const bad = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'alimoallem', password: 'wrongpassword' },
      });
      assert.equal(bad.status, 403);
    }

    const lockedOut = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'alimoallem', password: 'StrongPassword123' },
    });
    assert.equal(lockedOut.status, 429);
    assert.equal(lockedOut.json.error, 'RATE_LIMITED');
    assert.ok(Number(lockedOut.headers.get('retry-after')) > 0);

    // بعد انتهاء مدة القفل (16 دقيقة) الدخول الصحيح يرجع يشتغل
    now = new Date(now.getTime() + 16 * 60 * 1000);
    const unlocked = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'alimoallem', password: 'StrongPassword123' },
    });
    assert.equal(unlocked.status, 200);

    // rate limit على الحجز لنفس الرقم
    for (let i = 0; i < 6; i += 1) {
      await api('/api/bookings', {
        method: 'POST',
        body: {
          name: 'عميل ضغط',
          phone: '01112223334',
          barberId: 1,
          serviceId: 1,
          date: '2026-12-25',
          start: 12 * 60 + i * 30,
        },
      });
    }
    const seventh = await api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'عميل ضغط',
        phone: '01112223334',
        barberId: 1,
        serviceId: 1,
        date: '2026-12-25',
        start: 18 * 60,
      },
    });
    assert.equal(seventh.status, 429);
    assert.equal(seventh.json.error, 'RATE_LIMITED');
  } finally {
    await app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
