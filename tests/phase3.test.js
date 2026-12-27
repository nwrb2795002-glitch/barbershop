const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const time = require('../src/logic/time');
const qr = require('../src/logic/qr');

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
      { name: 'تنظيف بشرة', durationMin: 45, pricePiasters: 15000 },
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

async function startTestApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p3-'));
  let now = time.fromCairo('2026-12-24', 13, 0);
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
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, cookie, text, json };
  }

  return {
    app,
    api,
    setNow: (next) => { now = next; },
    close: async () => {
      await app.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('المرحلة 3: تعدد الخدمات، أسعار ومدد مخصصة للحلاق، البريك، الفاصل، وتعديل الميعاد', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // تخصيص سعر ومدة الخدمة 1 للحلاق رقم 2 (محمود): 150 ج.م و45 دقيقة
    const customSvc = await ctx.api('/api/admin/barber-services', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 2, serviceId: 1, pricePiasters: 15000, durationMin: 45, isAvailable: true },
    });
    assert.equal(customSvc.status, 200);

    // إضافة بريك للحلاق 1 يوم الجمعة من 4:00 م لـ 4:30 م
    const addBrk = await ctx.api('/api/admin/barber-breaks', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 1, date: '2026-12-25', startMin: 16 * 60, endMin: 16 * 60 + 30, label: 'راحة' },
    });
    assert.equal(addBrk.status, 201);

    // ضبط فاصل 15 دقيقة بين العملاء
    const setBuf = await ctx.api('/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        name: 'صالون المعلّم',
        address: '12 شارع الجمهورية',
        bufferMin: 15,
      },
    });
    assert.equal(setBuf.status, 200);

    // حجز متعدد الخدمات (1 + 2) مع حسن: 30 + 15 = 45 دقيقة، 100 + 50 = 150 ج.م
    const multiBook = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'طارق عادل',
        phone: '01011112222',
        barberId: 1,
        serviceIds: [1, 2],
        date: '2026-12-25',
        start: 15 * 60, // 3:00 -> 3:45 (+15 فاصل = 4:00)
      },
    });
    assert.equal(multiBook.status, 201);
    assert.equal(multiBook.json.appointment.duration, 45);
    assert.equal(multiBook.json.appointment.pricePiasters, 15000);
    assert.equal(multiBook.json.appointment.services.length, 2);

    // حجز تاني مع محمود (خدمة 1 + 2 = 45 + 15 = 60 د، 150 + 50 = 200 ج.م)
    const mahmoudBook = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'أحمد علي',
        phone: '01022223333',
        barberId: 2,
        serviceIds: [1, 2],
        date: '2026-12-25',
        start: 15 * 60,
      },
    });
    assert.equal(mahmoudBook.status, 201);
    assert.equal(mahmoudBook.json.appointment.duration, 60);
    assert.equal(mahmoudBook.json.appointment.pricePiasters, 20000);

    // تعارض مع البريك (4:00 م) عند حسن
    const hitBreak = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'كريم',
        phone: '01033334444',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-25',
        start: 16 * 60,
      },
    });
    assert.equal(hitBreak.status, 409);
    assert.equal(hitBreak.json.error, 'TAKEN');

    // تعارض مع الفاصل (محمود يخلص 4:00 م + 15 د فاصل = 4:15 م)
    const hitBuffer = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'رامي',
        phone: '01044445555',
        barberId: 2,
        serviceIds: [2],
        date: '2026-12-25',
        start: 16 * 60,
      },
    });
    assert.equal(hitBuffer.status, 409);

    // تعديل ميعاد حجز طارق لـ 5:00 م
    const resched = await ctx.api('/api/bookings/reschedule', {
      method: 'POST',
      body: {
        code: multiBook.json.appointment.code,
        phone: '01011112222',
        date: '2026-12-25',
        start: 17 * 60,
      },
    });
    assert.equal(resched.status, 200);
    assert.equal(resched.json.appointment.start, 17 * 60);

    // الميعاد القديم (3:00 م) اتفتح لغيره بعد التعديل
    const bookOldSlot = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'عميل جديد',
        phone: '01055556666',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-25',
        start: 15 * 60,
      },
    });
    assert.equal(bookOldSlot.status, 201);
  } finally {
    await ctx.close();
  }
});

test('المرحلة 3: الطابور الموحد مع جدول الحجوزات وQR وبدون ما يلخبط المحجوزين', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // التحقق من توليد QR SVG حقيقي
    const qrRes = await ctx.api('/api/queue/qr.svg');
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.text.includes('<svg'));
    const matrix = qr.encodeMatrix('http://127.0.0.1:3000/?page=queue');
    assert.ok(matrix.length >= 21);

    // الساعة الآن 1:00 م (13:00)
    // يوجد حجز مؤكد عند حسن الساعة 1:30 م (13:30) لمدة 30 دقيقة (حتى 2:00 م)
    const booked = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'عميل محجوز',
        phone: '01012345678',
        barberId: 1,
        serviceIds: [1], // 30 دقيقة
        date: '2026-12-24',
        start: 13 * 60 + 30,
      },
    });
    assert.equal(booked.status, 201);

    // زبون من غير حجز يدخل الطابور لحسن لخدمة 45 دقيقة (مش هتكفي قبل 1:30 م لأن الفجوة 30 دقيقة بس!)
    // المفروض الجدولة تحط تذكرته الساعة 2:00 م (بعد الحجز المؤكد) ومتلخبطش المحجوز!
    const q1 = await ctx.api('/api/queue/join', {
      method: 'POST',
      body: {
        name: 'زبون طابور طويل',
        phone: '01099887766',
        barberId: 1,
        serviceIds: [3], // 45 دقيقة
      },
    });
    assert.equal(q1.status, 201);
    assert.equal(q1.json.entry.estimatedStart, 14 * 60); // 2:00 PM
    assert.equal(q1.json.entry.waitMinutes, 60);

    // لو زبون تاني جه يحجز أونلاين مع حسن الساعة 2:00 م دلوقتي يلاقيها مشغولة بالطابور!
    const conflictWithQueue = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'محاولة تعارض',
        phone: '01122334455',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-24',
        start: 14 * 60,
      },
    });
    assert.equal(conflictWithQueue.status, 409);
    assert.equal(conflictWithQueue.json.error, 'TAKEN');

    // زبون طابور بـ "أسرع حلاق" يختار محمود الفاضي الساعة 1:00 م فوراً!
    const qAny = await ctx.api('/api/queue/join', {
      method: 'POST',
      body: {
        name: 'زبون مستعجل',
        barberId: 'any',
        serviceIds: [1],
      },
    });
    assert.equal(qAny.status, 201);
    assert.equal(qAny.json.entry.barberId, 2);
    assert.equal(qAny.json.entry.estimatedStart, 13 * 60);
    assert.equal(qAny.json.entry.waitMinutes, 0);

    // متابعة التذكرة تعرض الموقف الحالي والوقت المتوقع
    const ticketCheck = await ctx.api(`/api/queue/ticket?code=${q1.json.entry.ticketCode}`);
    assert.equal(ticketCheck.status, 200);
    assert.equal(ticketCheck.json.ticket.estimatedStart, 14 * 60);

    // الإدارة تنهي تذكرة الطابور
    const qDone = await ctx.api(`/api/admin/queue/${q1.json.entry.id}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'done' },
    });
    assert.equal(qDone.status, 200);
  } finally {
    await ctx.close();
  }
});

test('المرحلة 3: قائمة الانتظار، تنبيه الإلغاء، عداد الغياب، والعربون اليدوي', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // تفعيل قاعدة: بعد 1 غياب يطلب عربون 50%
    await ctx.api('/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        name: 'صالون المعلّم',
        address: '12 شارع الجمهورية',
        noShowDepositThreshold: 1,
        depositType: 'percent',
        depositValue: 50,
        vodafoneCashNumber: '01000000009',
        instapayHandle: 'salon@instapay',
      },
    });

    // حجز أول لعميل وغاب عنه (no_show)
    const firstBook = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'كريم غايب',
        phone: '01077778888',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-25',
        start: 14 * 60,
      },
    });
    assert.equal(firstBook.status, 201);

    // تسجيل عميل تاني في قائمة الانتظار لنفس اليوم
    const waitRes = await ctx.api('/api/waitlist', {
      method: 'POST',
      body: {
        name: 'منتظر ميعاد',
        phone: '01066665555',
        barberId: 1,
        date: '2026-12-25',
        serviceIds: [1],
        preferredPeriod: 'evening',
      },
    });
    assert.equal(waitRes.status, 201);

    // العميل الأول اتسجل ماحضرش -> ينشئ تنبيه لقائمة الانتظار ويزود عداد غيابه إلى 1
    const markNoShow = await ctx.api(`/api/admin/appointments/${firstBook.json.appointment.id}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'no_show' },
    });
    assert.equal(markNoShow.status, 200);

    const adminState = await ctx.api('/api/admin/state', { cookie: adminCookie });
    assert.ok(adminState.json.data.notifications.some((n) => n.kind === 'waitlist_slot_opened'));
    const prof = adminState.json.data.customerProfiles.find((p) => p.phone === '01077778888');
    assert.equal(prof.noShowCount, 1);

    // نفس العميل لما يحجز تاني يتطلب منه عربون 50% (50 ج.م = 5000 قرش)
    const depCheck = await ctx.api('/api/bookings/deposit-check?phone=01077778888&barberId=1&serviceIds=1');
    assert.equal(depCheck.status, 200);
    assert.equal(depCheck.json.depositRequiredPiasters, 5000);

    const secondBook = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'كريم غايب',
        phone: '01077778888',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-26',
        start: 15 * 60,
      },
    });
    assert.equal(secondBook.status, 201);
    assert.equal(secondBook.json.appointment.status, 'pending_deposit');
    assert.equal(secondBook.json.appointment.depositRequiredPiasters, 5000);

    // إرسال بيانات تحويل InstaPay
    const sendDep = await ctx.api('/api/bookings/deposit', {
      method: 'POST',
      body: {
        code: secondBook.json.appointment.code,
        phone: '01077778888',
        depositMethod: 'instapay',
        depositReference: 'IPN-998811',
      },
    });
    assert.equal(sendDep.status, 200);
    assert.equal(sendDep.json.appointment.depositStatus, 'pending_verification');

    // تأكيد يدوي من الإدارة يحوّل الحجز لـ confirmed
    const verifyDep = await ctx.api(`/api/admin/appointments/${secondBook.json.appointment.id}/deposit`, {
      method: 'POST',
      cookie: adminCookie,
      body: { approve: true },
    });
    assert.equal(verifyDep.status, 200);
    assert.equal(verifyDep.json.appointment.depositStatus, 'verified');
    assert.equal(verifyDep.json.appointment.status, 'confirmed');
  } finally {
    await ctx.close();
  }
});
