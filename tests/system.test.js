const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const time = require('../src/logic/time');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=';

function defaultSetupPayload(overrides = {}) {
  const workingHours = Array.from({ length: 7 }, (_, d) => ({
    isClosed: d === 1,
    open: 12 * 60,
    close: 24 * 60,
  }));
  return {
    salon: {
      name: 'صالون المعلّم',
      about: 'حلاقة رجالي متكاملة',
      address: '12 شارع الجمهورية، المنصورة',
      phone: '01000000000',
      slotStep: 15,
      maxDaysAhead: 14,
      maxOpenBookingsPerPhone: 2,
    },
    admin: {
      displayName: 'صاحب الصالون',
      username: 'owner1',
      phone: '01011111111',
      password: 'OwnerStrongPassword1',
      alsoBarber: false,
    },
    services: [
      { name: 'قص شعر', durationMin: 30, pricePiasters: 10000 },
      { name: 'تهذيب دقن', durationMin: 20, pricePiasters: 6000 },
      { name: 'قص شعر ودقن', durationMin: 45, pricePiasters: 15000 },
    ],
    barbers: [
      { name: 'حسن', specialty: 'كلاسيك' },
      { name: 'محمود', specialty: 'تدريج' },
    ],
    workingHours,
    ...overrides,
  };
}

async function startTestApp(options = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-test-'));
  let now = options.now || time.fromCairo('2026-12-24', 13, 0);
  const app = createApp({
    dbPath: path.join(tempDir, 'salon.db'),
    uploadsDir: path.join(tempDir, 'uploads'),
    now: () => now,
    isProduction: options.isProduction ?? false,
    trustProxy: options.trustProxy ?? false,
    cookieSecure: options.cookieSecure ?? 'auto',
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function api(route, reqOptions = {}) {
    const headers = { ...(reqOptions.headers || {}) };
    if (reqOptions.cookie) headers.Cookie = reqOptions.cookie;
    let body;
    if (reqOptions.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(reqOptions.body);
    }
    const res = await fetch(`${baseUrl}${route}`, {
      method: reqOptions.method || 'GET',
      headers,
      body,
      redirect: 'manual',
    });
    const setCookie = res.headers.get('set-cookie');
    const cookie = setCookie ? setCookie.split(';')[0] : reqOptions.cookie || '';
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, setCookie, cookie, text, json };
  }

  async function setupDefault() {
    const res = await api('/api/setup', { method: 'POST', body: defaultSetupPayload() });
    assert.equal(res.status, 201);
    return res;
  }

  async function close() {
    await app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    app,
    baseUrl,
    api,
    setupDefault,
    setNow: (next) => { now = next; },
    close,
  };
}

test('أول تشغيل يتطلب معالج الإعداد ولا توجد كلمات مرور افتراضية', async () => {
  const ctx = await startTestApp();
  try {
    const status = await ctx.api('/api/setup/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.setupCompleted, false);

    const pub = await ctx.api('/api/public');
    assert.equal(pub.status, 200);
    assert.equal(pub.json.setupCompleted, false);
    assert.equal(pub.json.data, null);

    const blockedBook = await ctx.api('/api/bookings', { method: 'POST', body: {} });
    assert.equal(blockedBook.status, 503);
    assert.equal(blockedBook.json.error, 'SETUP_REQUIRED');

    const setupRes = await ctx.setupDefault();
    assert.equal(setupRes.json.user.username, 'owner1');
    assert.equal(setupRes.json.user.role, 'admin');
    const adminCookie = setupRes.cookie;

    // إعادة تشغيل معالج الإعداد مرفوضة
    const secondSetup = await ctx.api('/api/setup', { method: 'POST', body: defaultSetupPayload() });
    assert.equal(secondSetup.status, 409);
    assert.equal(secondSetup.json.error, 'SETUP_ALREADY_DONE');

    // إضافة منتج للمخزن بعد الإعداد
    const prod = await ctx.api('/api/admin/products', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'واكس شعر', pricePiasters: 9000, costPiasters: 5000, stock: 10, minStock: 2 },
    });
    assert.equal(prod.status, 200);
  } finally {
    await ctx.close();
  }
});

test('تدفق العميل الكامل: الخصوصية، الحجز، الاستعلام، الإلغاء، والطلب الخاص مع الصورة', async () => {
  const ctx = await startTestApp();
  try {
    await ctx.setupDefault();

    const pub = await ctx.api('/api/public');
    assert.equal(pub.status, 200);
    assert.equal(pub.json.setupCompleted, true);
    assert.ok(pub.json.data.appointments.every((a) => !('phone' in a) && !('customerName' in a)));

    const friday = '2026-12-25';
    const created = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'عمر خالد',
        phone: '01099887766',
        barberId: 1,
        serviceId: 1,
        date: friday,
        start: 15 * 60,
        notes: 'تخفيف من الجناب',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.appointment.pricePiasters, 10000);
    const code = created.json.appointment.code;
    assert.match(code, /^\d{6}$/);

    const conflict = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'عميل تاني',
        phone: '01122334455',
        barberId: 1,
        serviceId: 1,
        date: friday,
        start: 15 * 60,
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error, 'TAKEN');

    const lookup = await ctx.api(`/api/bookings/lookup?code=${code}&phone=01099887766`);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.json.appointment.customerName, 'عمر خالد');
    assert.equal(lookup.json.canCancel, true);

    const cancelled = await ctx.api('/api/bookings/cancel', {
      method: 'POST',
      body: { code, phone: '01099887766' },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.appointment.status, 'cancelled');

    const badImg = await ctx.api('/api/requests', {
      method: 'POST',
      body: {
        name: 'سعيد',
        phone: '01011112222',
        barberId: 2,
        serviceId: 1,
        date: friday,
        start: 16 * 60,
        details: 'قصة كلاسيك مع صورة',
        pricePiasters: 12000,
        photoData: 'data:image/png;base64,bm90LWEtcG5n',
      },
    });
    assert.equal(badImg.status, 400);
    assert.equal(badImg.json.error, 'BAD_IMAGE');

    const reqCreated = await ctx.api('/api/requests', {
      method: 'POST',
      body: {
        name: 'سعيد',
        phone: '01011112222',
        barberId: 2,
        serviceId: 1,
        date: friday,
        start: 16 * 60,
        details: 'قصة كلاسيك مع صورة',
        pricePiasters: 12000,
        photoData: TINY_PNG_DATA_URL,
      },
    });
    assert.equal(reqCreated.status, 201);
    assert.match(reqCreated.json.request.photo, /^\/uploads\/[a-f0-9]{32}\.png$/);

    const imgRes = await ctx.api(reqCreated.json.request.photo);
    assert.equal(imgRes.status, 200);

    const reqLookup = await ctx.api('/api/requests/lookup', {
      method: 'POST',
      body: { code: reqCreated.json.request.code, phone: '01011112222' },
    });
    assert.equal(reqLookup.status, 200);
    assert.equal(reqLookup.json.requests.length, 1);
  } finally {
    await ctx.close();
  }
});

test('الصلاحيات، لوحة الحلاق، لوحة الإدارة، الكاشير، والتقارير', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.setupDefault();
    const adminCookie = setupRes.cookie;

    // إنشاء حساب للحلاق حسن وحساب للمحاسب/الحلاق محمود
    const addUser = await ctx.api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        username: 'hassan',
        displayName: 'حسن',
        role: 'barber',
        barberId: 1,
        password: 'BarberStrongPassword1',
      },
    });
    assert.equal(addUser.status, 200);

    const addProduct = await ctx.api('/api/admin/products', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'واكس', pricePiasters: 9000, costPiasters: 5000, stock: 10, minStock: 3 },
    });
    assert.equal(addProduct.status, 200);

    const unauthAdmin = await ctx.api('/api/admin/state');
    assert.equal(unauthAdmin.status, 401);

    const unauthBarber = await ctx.api('/api/barber/dashboard');
    assert.equal(unauthBarber.status, 401);

    const barberLogin = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'hassan', password: 'BarberStrongPassword1' },
    });
    assert.equal(barberLogin.status, 200);
    assert.equal(barberLogin.json.user.role, 'barber');
    const barberCookie = barberLogin.cookie;

    const barberToAdmin = await ctx.api('/api/admin/state', { cookie: barberCookie });
    assert.equal(barberToAdmin.status, 403);

    // حجز للحلاق 2
    const appt2 = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'خالد',
        phone: '01555555555',
        barberId: 2,
        serviceId: 1,
        date: '2026-12-25',
        start: 16 * 60,
      },
    });
    assert.equal(appt2.status, 201);

    const otherBarberAppt = await ctx.api(`/api/barber/appointments/${appt2.json.appointment.id}/status`, {
      method: 'PATCH',
      cookie: barberCookie,
      body: { status: 'done' },
    });
    assert.equal(otherBarberAppt.status, 403);

    const walkin = await ctx.api('/api/admin/bookings', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'عميل مباشر',
        phone: '01222334455',
        barberId: 1,
        serviceId: 1,
        date: '2026-12-24',
        start: 16 * 60,
      },
    });
    assert.equal(walkin.status, 201);
    assert.equal(walkin.json.appointment.source, 'walkin');

    const barberDash = await ctx.api('/api/barber/dashboard?date=2026-12-24', { cookie: barberCookie });
    assert.equal(barberDash.status, 200);
    assert.equal(barberDash.json.barber.id, 1);
    assert.ok(barberDash.json.appointments.every((a) => a.barberId === 1));

    const sale = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        appointmentId: walkin.json.appointment.id,
        barberId: 1,
        services: [[1, 1]],
        products: [[1, 2]],
        discountPiasters: 2000,
        payment: 'card',
      },
    });
    assert.equal(sale.status, 201);
    assert.equal(sale.json.sale.totalPiasters, 26000);

    const exp = await ctx.api('/api/admin/expenses', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: 'شامبو ومناديل', category: 'خامات ومستلزمات', amountPiasters: 4000, date: '2026-12-24' },
    });
    assert.equal(exp.status, 201);

    const reports = await ctx.api('/api/admin/reports?from=2026-12-24&to=2026-12-24', { cookie: adminCookie });
    assert.equal(reports.status, 200);
    assert.equal(reports.json.report.byPayment.card, 26000);
    assert.equal(reports.json.report.spentPiasters, 4000);

    const customers = await ctx.api('/api/admin/customers', { cookie: adminCookie });
    assert.equal(customers.status, 200);
    assert.ok(customers.json.customers.some((c) => c.phone === '01222334455'));

    const settingsUpdate = await ctx.api('/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        name: 'صالون المعلّم الجديد',
        about: 'خدمة متميزة',
        address: 'شارع النيل',
        phone: '01000000001',
        slotStep: 15,
        maxDaysAhead: 21,
        maxOpenBookingsPerPhone: 3,
      },
    });
    assert.equal(settingsUpdate.status, 200);

    const pwChange = await ctx.api('/api/auth/password', {
      method: 'POST',
      cookie: adminCookie,
      body: { currentPassword: 'OwnerStrongPassword1', newPassword: 'NewStrongPassword1' },
    });
    assert.equal(pwChange.status, 200);

    const oldLogin = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'owner1', password: 'OwnerStrongPassword1' },
    });
    assert.equal(oldLogin.status, 403);

    const newLogin = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'owner1', password: 'NewStrongPassword1' },
    });
    assert.equal(newLogin.status, 200);

    const legacy = await ctx.api('/admin.html');
    assert.equal(legacy.status, 302);
    assert.equal(legacy.headers.get('location'), '/?page=admin');

    const rootPage = await ctx.api('/');
    assert.equal(rootPage.status, 200);
    assert.ok(rootPage.text.includes('صالون المعلّم'));
  } finally {
    await ctx.close();
  }
});

test('دوال time تعمل بشكل متطابق', () => {
  assert.equal(time.addDays('2026-12-24', 1), '2026-12-25');
});
