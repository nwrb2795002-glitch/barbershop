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
      { name: 'عمرو', specialty: 'شبابي' },
    ],
    workingHours: Array.from({ length: 7 }, (_, d) => ({
      isClosed: d === 1,
      open: 12 * 60,
      close: 24 * 60,
    })),
  };
}

async function startTestApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-p4-'));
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

test('المرحلة 4: فاتورة بضغطة من الحجز والطابور، الدفع المقسّم، الإكرامية، ومنع التكرار بـ idempotency', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // حجز متعدد الخدمات (1 + 2 = 15000 قرش)
    const appt = await ctx.api('/api/bookings', {
      method: 'POST',
      body: {
        name: 'سعيد فؤاد',
        phone: '01011112222',
        barberId: 1,
        serviceIds: [1, 2],
        date: '2026-12-24',
        start: 15 * 60,
      },
    });
    assert.equal(appt.status, 201);

    // تحصيل بضغطة (بدون إرسال services صراحة) + خصم 1000 قرش + إكرامية 2000 قرش + دفع مقسم (10000 كاش + 6000 فيزا = 16000)
    const badSplit = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        appointmentId: appt.json.appointment.id,
        discountPiasters: 1000,
        tipPiasters: 2000,
        payment: 'split',
        payments: [
          { method: 'cash', amountPiasters: 10000 },
          { method: 'card', amountPiasters: 5000 },
        ],
      },
    });
    assert.equal(badSplit.status, 400);
    assert.equal(badSplit.json.error, 'SPLIT_MISMATCH');

    const saleRes = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        appointmentId: appt.json.appointment.id,
        discountPiasters: 1000,
        tipPiasters: 2000,
        payment: 'split',
        payments: [
          { method: 'cash', amountPiasters: 10000 },
          { method: 'card', amountPiasters: 6000 },
        ],
        idempotencyKey: 'idem-sale-1',
      },
    });
    assert.equal(saleRes.status, 201);
    assert.equal(saleRes.json.sale.totalPiasters, 14000);
    assert.equal(saleRes.json.sale.tipPiasters, 2000);

    // إعادة إرسال نفس الطلب بنفس idempotencyKey لا تسجّل فاتورة تانية
    const dupRes = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        appointmentId: appt.json.appointment.id,
        discountPiasters: 1000,
        tipPiasters: 2000,
        payment: 'split',
        payments: [
          { method: 'cash', amountPiasters: 10000 },
          { method: 'card', amountPiasters: 6000 },
        ],
        idempotencyKey: 'idem-sale-1',
      },
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.deduplicated, true);
    assert.equal(dupRes.json.sale.id, saleRes.json.sale.id);

    // فاتورة بضغطة من الطابور
    const qJoin = await ctx.api('/api/queue/join', {
      method: 'POST',
      body: { name: 'طابور كاشير', barberId: 2, serviceIds: [1] },
    });
    assert.equal(qJoin.status, 201);

    const qSale = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        queueEntryId: qJoin.json.entry.id,
        payment: 'wallet',
      },
    });
    assert.equal(qSale.status, 201);
    assert.equal(qSale.json.sale.totalPiasters, 10000);
  } finally {
    await ctx.close();
  }
});

test('المرحلة 4: عمولات ومرتبات وإيجار كرسي الحلاقين، السلف والخصومات، تقفيل اليومية، المخزن، والتدقيق', async () => {
  const ctx = await startTestApp();
  try {
    const setupRes = await ctx.api('/api/setup', { method: 'POST', body: setupPayload() });
    const adminCookie = setupRes.cookie;

    // 1. ضبط نماذج حساب الحلاقين:
    // حلاق 1 (حسن): نسبة 50% خدمات، 10% منتجات
    await ctx.api('/api/admin/barbers', {
      method: 'POST',
      cookie: adminCookie,
      body: { id: 1, name: 'حسن', payModel: 'commission', commissionPct: 50, productCommissionPct: 10 },
    });
    // حلاق 2 (محمود): مرتب شهري 3000 ج.م (300000 قرش => 10000 قرش في اليوم الواحد) + 20% خدمات
    await ctx.api('/api/admin/barbers', {
      method: 'POST',
      cookie: adminCookie,
      body: { id: 2, name: 'محمود', payModel: 'salary', fixedSalaryPiasters: 300000, commissionPct: 20 },
    });
    // حلاق 3 (عمرو): إيجار كرسي يومي 150 ج.م (15000 قرش)
    await ctx.api('/api/admin/barbers', {
      method: 'POST',
      cookie: adminCookie,
      body: { id: 3, name: 'عمرو', payModel: 'chair_rent', chairRentPiasters: 15000, chairRentPeriod: 'daily' },
    });

    // 2. إضافة منتج ومشتريات مخزن + حركة تعديل
    await ctx.api('/api/admin/products', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'واكس', pricePiasters: 10000, costPiasters: 5000, stock: 2, minStock: 3 },
    });
    const purch = await ctx.api('/api/admin/stock/purchase', {
      method: 'POST',
      cookie: adminCookie,
      body: { productId: 1, qty: 4, unitCostPiasters: 5500, supplier: 'مورد القاهرة', recordExpense: true },
    });
    assert.equal(purch.status, 201);
    assert.equal(purch.json.product.stock, 6);
    assert.equal(purch.json.product.costPiasters, 5500);

    // 3. فتح درج الكاشير برصيد بداية 500 ج.م (50000 قرش)
    const openDrawer = await ctx.api('/api/admin/drawer/open', {
      method: 'POST',
      cookie: adminCookie,
      body: { openingBalancePiasters: 50000 },
    });
    assert.equal(openDrawer.status, 201);

    // 4. فاتورة لحسن: خدمة 100 ج.م + منتج 100 ج.م = 200 ج.م كاش + إكرامية 30 ج.م كاش => إجمالي الكاش 230 ج.م (23000)
    const s1 = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        barberId: 1,
        services: [[1, 1]],
        products: [[1, 1]],
        tipPiasters: 3000,
        payment: 'cash',
      },
    });
    assert.equal(s1.status, 201);

    // فاتورة لمحمود: خدمة 100 ج.م فيزا
    const s2 = await ctx.api('/api/admin/sales', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 2, services: [[1, 1]], payment: 'card' },
    });
    assert.equal(s2.status, 201);

    // 5. سلفة لحسن 40 ج.م (4000) من الدرج + خصم 10 ج.م (1000) + تحصيل إيجار كرسي من عمرو 150 ج.م (15000) للدرج
    await ctx.api('/api/admin/barber-ledger', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 1, entryType: 'advance', amountPiasters: 4000, note: 'سلفة يومية', paidFromDrawer: true },
    });
    await ctx.api('/api/admin/barber-ledger', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 1, entryType: 'deduction', amountPiasters: 1000, note: 'تأخير', paidFromDrawer: false },
    });
    await ctx.api('/api/admin/barber-ledger', {
      method: 'POST',
      cookie: adminCookie,
      body: { barberId: 3, entryType: 'chair_rent', amountPiasters: 15000, note: 'إيجار اليوم', paidFromDrawer: true },
    });

    // كشف حساب حسن ليوم 2026-12-24:
    // عمولة خدمات = 50% × 10000 = 5000
    // عمولة منتج = 10% × 10000 = 1000
    // إكرامية = 3000
    // سلفة = 4000، خصم = 1000
    // صافي مستحق = 5000 + 1000 + 3000 - 4000 - 1000 = 4000 قرش
    const st1 = await ctx.api('/api/admin/barbers/1/statement?from=2026-12-24&to=2026-12-24', { cookie: adminCookie });
    assert.equal(st1.status, 200);
    assert.equal(st1.json.statement.serviceCommissionPiasters, 5000);
    assert.equal(st1.json.statement.productCommissionPiasters, 1000);
    assert.equal(st1.json.statement.tipsPiasters, 3000);
    assert.equal(st1.json.statement.netPayablePiasters, 4000);

    // كشف حساب محمود (مرتب يوم واحد = 10000 + 20% × 10000 = 12000)
    const st2 = await ctx.api('/api/admin/barbers/2/statement?from=2026-12-24&to=2026-12-24', { cookie: adminCookie });
    assert.equal(st2.json.statement.salaryDuePiasters, 10000);
    assert.equal(st2.json.statement.serviceCommissionPiasters, 2000);
    assert.equal(st2.json.statement.netPayablePiasters, 12000);

    // كشف حساب عمرو (إيجار كرسي 15000 مدفوع بالكامل => صافي 0)
    const st3 = await ctx.api('/api/admin/barbers/3/statement?from=2026-12-24&to=2026-12-24', { cookie: adminCookie });
    assert.equal(st3.json.statement.chairRentDuePiasters, 15000);
    assert.equal(st3.json.statement.chairRentPaidPiasters, 15000);
    assert.equal(st3.json.statement.netPayablePiasters, 0);

    // 6. تقفيل اليومية:
    // بداية: 50000 + كاش س1 (23000) + إيجار كرسي (15000) - مصروف شراء المخزن (4×5500 = 22000) - سلفة (4000) = 62000 قرش
    const closeDrawer = await ctx.api('/api/admin/drawer/close', {
      method: 'POST',
      cookie: adminCookie,
      body: { actualCashPiasters: 61500, notes: 'فكة ناقصة 5 جنيه' },
    });
    assert.equal(closeDrawer.status, 200);
    assert.equal(closeDrawer.json.drawer.expectedCashPiasters, 62000);
    assert.equal(closeDrawer.json.drawer.actualCashPiasters, 61500);
    assert.equal(closeDrawer.json.drawer.variancePiasters, -500);
    assert.equal(closeDrawer.json.drawer.closedByName, 'صاحب الصالون');

    // 7. إلغاء فاتورة بسبب يرجّع المخزن ويسجل في audit_logs
    const voidWithoutReason = await ctx.api(`/api/admin/sales/${s1.json.sale.id}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: '' },
    });
    assert.equal(voidWithoutReason.status, 400);
    assert.equal(voidWithoutReason.json.error, 'VOID_REASON');

    const voidRes = await ctx.api(`/api/admin/sales/${s1.json.sale.id}/void`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'خطأ في اختيار المنتج' },
    });
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.json.sale.isVoided, true);

    const adminState = await ctx.api('/api/admin/state', { cookie: adminCookie });
    // المخزون رجع 6 بعد إلغاء الفاتورة
    assert.equal(adminState.json.data.products[0].stock, 6);
    // سجل التدقيق يحتوي على فتح الدرج، الشراء، قيد الحلاق، قفل الدرج، وإلغاء الفاتورة
    const actions = adminState.json.data.auditLogs.map((l) => l.action);
    assert.ok(actions.includes('DRAWER_OPENED'));
    assert.ok(actions.includes('STOCK_PURCHASE'));
    assert.ok(actions.includes('LEDGER_ADDED'));
    assert.ok(actions.includes('DRAWER_CLOSED'));
    assert.ok(actions.includes('SALE_VOIDED'));
  } finally {
    await ctx.close();
  }
});
