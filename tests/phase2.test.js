const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const time = require('../src/logic/time');

function setupPayload() {
  return {
    salon: {
      name: 'صالون المعلّم',
      about: 'صالون متكامل',
      address: '12 شارع الجمهورية',
      phone: '01000000000',
      slotStep: 15,
      maxDaysAhead: 14,
      maxOpenBookingsPerPhone: 3,
    },
    admin: {
      displayName: 'المعلّم',
      username: 'owner',
      password: 'OwnerPassword123',
      alsoBarber: true,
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
      close: 24 * 60,
    })),
  };
}

async function startTestApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p2-'));
  const now = time.fromCairo('2026-12-24', 13, 0);
  const app = createApp({
    dbPath: path.join(tempDir, 'salon.db'),
    uploadsDir: path.join(tempDir, 'uploads'),
    now: () => now,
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
    const json = await res.json().catch(() => null);
    return { status: res.status, cookie, json };
  }

  return {
    app,
    api,
    close: async () => {
      await app.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('المرحلة 2: حساب العميل، الحجز كزائر، ربط الحجز القديم برقم الحجز، والمفضل والإلغاء', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    assert.equal(setupRes.status, 201);

    // 1. حجز كزائر قبل ما يسجل حساب
    const guestBook = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'خالد سامي',
        phone: '01055556666',
        barberId: 1,
        serviceId: 1,
        date: '2026-12-25',
        start: 14 * 60,
      },
    });
    assert.equal(guestBook.status, 201);
    const guestCode = guestBook.json.appointment.code;

    // 2. تسجيل عميل بنفس الموبايل - لا يربط الحجز القديم تلقائياً بالموبايل وحده
    const reg = await ctx.api('/api/auth/register/customer', {
      method: 'POST',
      body: { name: 'خالد سامي', phone: '01055556666', password: 'CustPassword1' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'customer');
    const custCookie = reg.cookie;

    const dash1 = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dash1.status, 200);
    assert.equal(dash1.json.data.appointments.length, 0);

    // 3. ربط حجز قديم برقم الحجز الخطأ يترفض (لا يكتفي بالموبايل)
    const badClaim = await ctx.api('/api/customer/claim-booking', {
      method: 'POST',
      cookie: custCookie,
      body: { code: '000000', phone: '01055556666' },
    });
    assert.equal(badClaim.status, 404);
    assert.equal(badClaim.json.error, 'CLAIM_MISMATCH');

    // 4. ربط الحجز القديم برقم الحجز + الموبايل ينجح ويظهر في حسابه
    const goodClaim = await ctx.api('/api/customer/claim-booking', {
      method: 'POST',
      cookie: custCookie,
      body: { code: guestCode, phone: '01055556666' },
    });
    assert.equal(goodClaim.status, 200);

    // عميل آخر يحاول سرقة نفس الحجز يترفض
    const reg2 = await ctx.api('/api/auth/register/customer', {
      method: 'POST',
      body: { name: 'متطفل', phone: '01099990000', password: 'CustPassword2' },
    });
    const stealAttempt = await ctx.api('/api/customer/claim-booking', {
      method: 'POST',
      cookie: reg2.cookie,
      body: { code: guestCode, phone: '01055556666' },
    });
    assert.equal(stealAttempt.status, 409);
    assert.equal(stealAttempt.json.error, 'ALREADY_CLAIMED');

    // 5. تحديث الحلاق المفضل
    const prof = await ctx.api('/api/customer/profile', {
      method: 'PUT',
      cookie: custCookie,
      body: { displayName: 'خالد سامي', favoriteBarberId: 1 },
    });
    assert.equal(prof.status, 200);

    // 6. حجز وهو مسجل دخول يربط بالحساب ويقدر يلغيه من حسابه
    const custBook = await ctx.api('/api/bookings', {
      method: 'POST',
      cookie: custCookie,
      body: {
        name: 'خالد سامي',
        phone: '01055556666',
        barberId: 1,
        serviceId: 1,
        date: '2026-12-25',
        start: 16 * 60,
      },
    });
    assert.equal(custBook.status, 201);

    const dash2 = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dash2.json.data.appointments.length, 2);
    assert.equal(dash2.json.data.profile.favoriteBarberId, 1);

    // عميل تاني ميقدرش يلغي حجز الأول
    const otherCancel = await ctx.api(`/api/customer/bookings/${custBook.json.appointment.id}/cancel`, {
      method: 'POST',
      cookie: reg2.cookie,
    });
    assert.equal(otherCancel.status, 403);

    const myCancel = await ctx.api(`/api/customer/bookings/${custBook.json.appointment.id}/cancel`, {
      method: 'POST',
      cookie: custCookie,
    });
    assert.equal(myCancel.status, 200);
    assert.equal(myCancel.json.appointment.status, 'cancelled');
  } finally {
    await ctx.close();
  }
});

test('المرحلة 2: تسجيل الحلاق وموافقة المدير، Reset الباسورد، إيقاف الحساب، ودور الكاشير', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // 1. حلاق يسجل حسابه -> يدخل في حالة مستني موافقة
    const regBarber = await ctx.api('/api/auth/register/barber', {
      method: 'POST',
      body: {
        displayName: 'طارق الحلاق',
        username: 'tarek',
        phone: '01122334455',
        specialty: 'استشوار وصبغة',
        password: 'TarekPassword1',
      },
    });
    assert.equal(regBarber.status, 201);
    assert.equal(regBarber.json.user.approvalStatus, 'pending');
    const tarekUserId = regBarber.json.user.id;

    // محاولة الدخول قبل الموافقة تترفض بـ ACCOUNT_PENDING
    const loginBefore = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'tarek', password: 'TarekPassword1' },
    });
    assert.equal(loginBefore.status, 403);
    assert.equal(loginBefore.json.error, 'ACCOUNT_PENDING');

    // 2. المدير يوافق على تسجيل الحلاق وينشئ له ملف حلاق
    const approve = await ctx.api(`/api/admin/barbers/${tarekUserId}/review`, {
      method: 'POST',
      cookie: adminCookie,
      body: { approve: true },
    });
    assert.equal(approve.status, 200);

    const loginAfter = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'tarek', password: 'TarekPassword1' },
    });
    assert.equal(loginAfter.status, 200);
    const tarekCookie = loginAfter.cookie;
    assert.ok(loginAfter.json.user.barberId > 0);

    // 3. المدير يعمل Reset باسورد لطارق -> الجلسة القديمة تبطل ويطلب تغيير الباسورد المؤقت
    const resetRes = await ctx.api(`/api/admin/users/${tarekUserId}/reset-password`, {
      method: 'POST',
      cookie: adminCookie,
      body: { newPassword: 'TempPass999' },
    });
    assert.equal(resetRes.status, 200);

    const oldSessionRes = await ctx.api('/api/barber/dashboard', { cookie: tarekCookie });
    assert.equal(oldSessionRes.status, 401);

    const tempLogin = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'tarek', password: 'TempPass999' },
    });
    assert.equal(tempLogin.status, 200);
    assert.equal(tempLogin.json.user.mustChangePassword, true);

    // محاولة الوصول للوحة قبل تغيير الباسورد المؤقت تترفض من السيرفر
    const blockedDash = await ctx.api('/api/barber/dashboard', { cookie: tempLogin.cookie });
    assert.equal(blockedDash.status, 403);
    assert.equal(blockedDash.json.error, 'MUST_CHANGE_PASSWORD');

    const changeTemp = await ctx.api('/api/auth/password', {
      method: 'POST',
      cookie: tempLogin.cookie,
      body: { currentPassword: 'TempPass999', newPassword: 'NewTarekPassword2' },
    });
    assert.equal(changeTemp.status, 200);

    const unblockedDash = await ctx.api('/api/barber/dashboard', { cookie: tempLogin.cookie });
    assert.equal(unblockedDash.status, 200);

    // 4. إضافة كاشير: يشتغل على الكاشير والـ walk-in وممنوع من لوحة المدير
    const addCashier = await ctx.api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        username: 'cashier1',
        displayName: 'أمين الاستقبال',
        role: 'cashier',
        password: 'CashierPassword1',
      },
    });
    assert.equal(addCashier.status, 200);

    const cashierLogin = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'cashier1', password: 'CashierPassword1' },
    });
    assert.equal(cashierLogin.status, 200);
    const cashierCookie = cashierLogin.cookie;

    const cashierOk = await ctx.api('/api/cashier/state', { cookie: cashierCookie });
    assert.equal(cashierOk.status, 200);
    const cashierAdminBlocked = await ctx.api('/api/admin/state', { cookie: cashierCookie });
    assert.equal(cashierAdminBlocked.status, 403);
    const cashierBarberBlocked = await ctx.api('/api/barber/dashboard', { cookie: cashierCookie });
    assert.equal(cashierBarberBlocked.status, 403);

    // الكاشير يسجل حجز ويحصل فاتورة
    const walkin = await ctx.api('/api/cashier/bookings', {
      method: 'POST',
      cookie: cashierCookie,
      body: {
        name: 'عميل كاشير',
        phone: '01234567890',
        barberId: loginAfter.json.user.barberId,
        serviceId: 1,
        date: '2026-12-24',
        start: 15 * 60,
      },
    });
    assert.equal(walkin.status, 201);

    const bill = await ctx.api('/api/cashier/sales', {
      method: 'POST',
      cookie: cashierCookie,
      body: {
        appointmentId: walkin.json.appointment.id,
        barberId: loginAfter.json.user.barberId,
        services: [[1, 1]],
        products: [],
        discountPiasters: 0,
        payment: 'cash',
      },
    });
    assert.equal(bill.status, 201);

    // 5. إيقاف حساب الحلاق طارق بدون مسح تاريخه أو فواتيره
    const disable = await ctx.api(`/api/admin/users/${tarekUserId}/status`, {
      method: 'POST',
      cookie: adminCookie,
      body: { isActive: false, reason: 'سفر' },
    });
    assert.equal(disable.status, 200);

    const disabledDash = await ctx.api('/api/barber/dashboard', { cookie: tempLogin.cookie });
    assert.equal(disabledDash.status, 401);

    const loginDisabled = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'tarek', password: 'NewTarekPassword2' },
    });
    assert.equal(loginDisabled.status, 403);
    assert.equal(loginDisabled.json.error, 'ACCOUNT_DISABLED');

    // التاريخ والفواتير والحجوزات مازالت محفوظة في النظام
    const adminState = await ctx.api('/api/admin/state', { cookie: adminCookie });
    assert.ok(adminState.json.data.appointments.some((a) => a.id === walkin.json.appointment.id));
    assert.ok(adminState.json.data.sales.some((s) => s.id === bill.json.sale.id));
  } finally {
    await ctx.close();
  }
});
