const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const time = require('../src/logic/time');
const retention = require('../src/logic/retention');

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

async function startTestApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p5-'));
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
    const data = await res.json().catch(() => ({}));
    return { status: res.status, cookie, data, res };
  }

  return {
    baseUrl,
    api,
    async cleanup() {
      await new Promise((resolve) => app.server.close(resolve));
      app.db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test('Phase 5: WhatsApp URLs format Egyptian phones and Arabic templates safely', () => {
  assert.equal(retention.toWhatsAppPhone('01012345678'), '201012345678');
  assert.equal(retention.toWhatsAppPhone('12345'), '');

  const confirmUrl = retention.whatsAppLink('confirm', {
    salonName: 'صالون المعلّم',
    customerName: 'مصطفى',
    barberName: 'حسن',
    date: '2026-12-25',
    start: 15 * 60,
    code: '5511',
    phone: '01012345678',
  });
  assert.ok(confirmUrl.startsWith('https://wa.me/201012345678?text='));
  assert.ok(decodeURIComponent(confirmUrl).includes('5511'));
  assert.ok(decodeURIComponent(confirmUrl).includes('حسن'));

  const remindUrl = retention.whatsAppLink('remind', { salonName: 'المعلّم', customerName: 'عماد', date: '2026-12-25', start: 16 * 60, phone: '01112345678' });
  assert.ok(decodeURIComponent(remindUrl).includes('بنفكرك'));

  const soonUrl = retention.whatsAppLink('queue_soon', { salonName: 'المعلّم', customerName: 'أحمد', ticketCode: 'Q1001', phone: '01212345678' });
  assert.ok(decodeURIComponent(soonUrl).includes('دورك قرب'));
  assert.ok(decodeURIComponent(soonUrl).includes('Q1001'));

  const missUrl = retention.whatsAppLink('miss_you', { salonName: 'المعلّم', customerName: 'كريم', phone: '01512345678' });
  assert.ok(decodeURIComponent(missUrl).includes('وحشتنا'));
});

test('Phase 5: Post-visit reviews require done status and verified ownership', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    assert.equal(setupRes.status, 201);
    const adminCookie = setupRes.cookie;

    // Guest creates booking
    const bookRes = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'خالد سامي',
        phone: '01099887766',
        barberId: 1,
        serviceIds: [1],
        date: '2026-12-25',
        start: 14 * 60,
      },
    });
    assert.equal(bookRes.status, 201);
    const appt = bookRes.data.appointment;

    // Cannot review while confirmed (not done yet)
    const prematureRes = await ctx.api('/api/reviews', {
      method: 'POST',
      body: { code: appt.code, phone: '01099887766', rating: 5, comment: 'ممتاز' },
    });
    assert.equal(prematureRes.status, 400);
    assert.equal(prematureRes.data.error, 'REVIEW_NOT_ALLOWED');

    // Admin marks done
    const doneRes = await ctx.api(`/api/admin/appointments/${appt.id}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'done' },
    });
    assert.equal(doneRes.status, 200);

    // Non-owner / wrong phone rejected with 403
    const hijackRes = await ctx.api('/api/reviews', {
      method: 'POST',
      body: { appointmentId: appt.id, rating: 1, comment: 'مزيف' },
    });
    assert.equal(hijackRes.status, 403);

    // Legitimate owner submits review via code + phone
    const okReview = await ctx.api('/api/reviews', {
      method: 'POST',
      body: { code: appt.code, phone: '01099887766', rating: 5, comment: 'شغل نضيف جداً' },
    });
    assert.equal(okReview.status, 201);
    assert.equal(okReview.data.review.rating, 5);

    // Duplicate review rejected
    const dupRes = await ctx.api('/api/reviews', {
      method: 'POST',
      body: { code: appt.code, phone: '01099887766', rating: 4, comment: 'مرة تانية' },
    });
    assert.equal(dupRes.status, 409);

    // Lookup shows review and canReview: false
    const lookupRes = await ctx.api(`/api/bookings/lookup?code=${appt.code}&phone=01099887766`);
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.data.canReview, false);
    assert.equal(lookupRes.data.review.rating, 5);

    // Public state exposes rating summary & review without phone
    const pub1 = await ctx.api('/api/public');
    assert.equal(pub1.data.data.barberRatings['1'].average, 5);
    assert.equal(pub1.data.data.barberRatings['1'].count, 1);
    assert.equal(pub1.data.data.reviews[0].customerPhone, undefined);

    // Admin hides review
    const hideRes = await ctx.api(`/api/admin/reviews/${okReview.data.review.id}/visibility`, {
      method: 'POST',
      cookie: adminCookie,
      body: { isVisible: false },
    });
    assert.equal(hideRes.status, 200);
    const pub2 = await ctx.api('/api/public');
    assert.equal(pub2.data.data.reviews.length, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('Phase 5: Barber photo gallery requires admin approval and enforces barber ownership', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // Create barber accounts linked to barber 1 and barber 2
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

    const loginB1 = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'hassan', password: 'BarberPassword1' },
    });
    const b1Cookie = loginB1.cookie;

    const loginB2 = await ctx.api('/api/auth/login', {
      method: 'POST',
      body: { username: 'mahmoud', password: 'BarberPassword2' },
    });
    const b2Cookie = loginB2.cookie;

    // Missing photo fails
    const emptyRes = await ctx.api('/api/barber/photos', {
      method: 'POST',
      cookie: b1Cookie,
      body: { caption: 'تجربة' },
    });
    assert.equal(emptyRes.status, 400);

    // Barber 1 uploads valid PNG -> status starts as pending
    const upRes = await ctx.api('/api/barber/photos', {
      method: 'POST',
      cookie: b1Cookie,
      body: { photoData: TINY_PNG_DATA_URL, caption: 'تدريج كلاسيك' },
    });
    assert.equal(upRes.status, 201);
    const photo = upRes.data.photo;
    assert.equal(photo.status, 'pending');
    assert.equal(photo.barberId, 1);

    // Public state does NOT expose pending photo
    const pubBefore = await ctx.api('/api/public');
    assert.equal(pubBefore.data.data.barberPhotos.length, 0);

    // Barber 2 cannot delete Barber 1 photo
    const b2Del = await ctx.api(`/api/barber/photos/${photo.id}`, {
      method: 'DELETE',
      cookie: b2Cookie,
    });
    assert.equal(b2Del.status, 403);

    // Admin approves photo
    const approveRes = await ctx.api(`/api/admin/barber-photos/${photo.id}/review`, {
      method: 'POST',
      cookie: adminCookie,
      body: { status: 'approved', reviewNote: 'ممتازة' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.photo.status, 'approved');

    // Public state now includes approved photo and file is served cleanly
    const pubAfter = await ctx.api('/api/public');
    assert.equal(pubAfter.data.data.barberPhotos.length, 1);
    const imgFetch = await fetch(`${ctx.baseUrl}${photo.photoPath}`);
    assert.equal(imgFetch.status, 200);
    assert.equal(imgFetch.headers.get('content-type'), 'image/png');

    // Barber 1 deletes own photo -> removed from DB and uploads directory
    const b1Del = await ctx.api(`/api/barber/photos/${photo.id}`, {
      method: 'DELETE',
      cookie: b1Cookie,
    });
    assert.equal(b1Del.status, 200);
    const imgAfterDel = await fetch(`${ctx.baseUrl}${photo.photoPath}`);
    assert.equal(imgAfterDel.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('Phase 5: Loyalty stamps accumulate, redeem free cheapest service, and roll back cleanly on void', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // Enable loyalty: 2 paid visits -> cheapest service free on next visit
    const setRes = await ctx.api('/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        name: 'صالون المعلّم',
        about: 'حلاقة رجالي',
        address: '12 شارع الجمهورية',
        loyaltyEnabled: true,
        loyaltyTargetVisits: 2,
        loyaltyRewardType: 'free_cheapest_service',
        loyaltyRewardValue: 0,
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.salon.loyaltyEnabled, true);
    assert.equal(setRes.data.salon.loyaltyTargetVisits, 2);

    // Register customer so we can inspect dashboard loyalty stamps too
    const custReg = await ctx.api('/api/auth/register/customer', {
      method: 'POST',
      body: { name: 'بلال طارق', phone: '01055443322', password: 'CustomerPassword1' },
    });
    assert.equal(custReg.status, 201);
    const custCookie = custReg.cookie;

    // Visit 1 & Visit 2 (قص شعر 100 EGP each -> accumulates 2 stamps)
    const sale1 = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 1, customerName: 'بلال طارق', phone: '01055443322', services: [[1, 1]], payment: 'cash' },
    });
    assert.equal(sale1.status, 201);
    const sale2 = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 1, customerName: 'بلال طارق', phone: '01055443322', services: [[1, 1]], payment: 'cash' },
    });
    assert.equal(sale2.status, 201);

    const dashReady = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dashReady.data.data.loyalty.stamps, 2);
    assert.equal(dashReady.data.data.loyalty.rewardReady, true);

    // Visit 3: redeem reward with قص شعر (100 EGP) + تهذيب دقن (50 EGP) -> 50 EGP discount!
    const sale3 = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        barberId: 1,
        customerName: 'بلال طارق',
        phone: '01055443322',
        services: [[1, 1], [2, 1]],
        redeemLoyalty: true,
        payment: 'cash',
      },
    });
    assert.equal(sale3.status, 201);
    assert.equal(sale3.data.sale.loyaltyDiscountPiasters, 5000);
    assert.equal(sale3.data.sale.totalPiasters, 10000);

    // After redemption: 2 - 2 = 0 (no stamp awarded on a redeemed visit)
    const dashAfterRedeem = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dashAfterRedeem.data.data.loyalty.stamps, 0);

    // Voiding redeemed sale restores the 2 stamps accurately
    const voidRes = await ctx.api(`/api/admin/sales/${sale3.data.sale.id}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'خطأ في الإدخال' },
    });
    assert.equal(voidRes.status, 200);
    const dashAfterVoid = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dashAfterVoid.data.data.loyalty.stamps, 2);
    assert.equal(dashAfterVoid.data.data.loyalty.rewardReady, true);

    // Voiding stamped sale1 decrements stamps from 2 -> 1
    const voidSale1 = await ctx.api(`/api/admin/sales/${sale1.data.sale.id}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'إلغاء فاتورة قديمة' },
    });
    assert.equal(voidSale1.status, 200);
    const dashAfterVoid1 = await ctx.api('/api/customer/dashboard', { cookie: custCookie });
    assert.equal(dashAfterVoid1.data.data.loyalty.stamps, 1);
    assert.equal(dashAfterVoid1.data.data.loyalty.rewardReady, false);
  } finally {
    await ctx.cleanup();
  }
});
