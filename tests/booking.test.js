const test = require('node:test');
const assert = require('node:assert/strict');
const time = require('../src/logic/time.js');
const validation = require('../src/logic/validation.js');
const booking = require('../src/logic/booking.js');
const admin = require('../src/logic/admin.js');
const shop = require('../src/logic/shop.js');
const requests = require('../src/logic/requests.js');

const NOW = time.fromCairo('2026-12-24', 13, 14);
const FRIDAY = '2026-12-25';
const at = (hour, minute = 0) => hour * 60 + minute;

function createFixtureDb() {
  const workingHours = time.DAY_NAMES.map((_, day) => ({
    isClosed: day === 1,
    open: 12 * 60,
    close: 24 * 60,
  }));
  return {
    salon: { name: 'صالون المعلّم', about: '', address: 'المنصورة', slotStep: 15, maxDaysAhead: 14, maxOpenBookingsPerPhone: 2 },
    barbers: [
      { id: 1, name: 'حسن', specialty: '', isActive: true },
      { id: 2, name: 'محمود', specialty: '', isActive: true },
      { id: 3, name: 'عمرو', specialty: '', isActive: true },
    ],
    services: [
      { id: 1, name: 'قص شعر', durationMin: 30, pricePiasters: 10000, isActive: true },
      { id: 2, name: 'تهذيب دقن', durationMin: 20, pricePiasters: 6000, isActive: true },
      { id: 3, name: 'قص شعر ودقن', durationMin: 45, pricePiasters: 15000, isActive: true },
    ],
    workingHours,
    daysOff: [],
    appointments: [],
    products: [],
    sales: [],
    expenses: [],
    requests: [],
  };
}

const request = (changes = {}) => ({
  name: 'عميل تجربة',
  phone: '01000000000',
  barberId: 1,
  serviceId: 1,
  date: FRIDAY,
  start: at(15),
  ...changes,
});

const book = (db, changes) => booking.createBooking(db, request(changes), NOW);

function dbWithLongBooking() {
  const db = createFixtureDb();
  assert.ok(book(db, { serviceId: 3 }).ok);
  return db;
}

test('تعارض: نفس الميعاد ونفس الحلاق', () => {
  assert.equal(book(dbWithLongBooking()).error, 'TAKEN');
});

test('تعارض: ميعاد بيبدأ في نص حجز موجود', () => {
  assert.equal(book(dbWithLongBooking(), { start: at(15, 30) }).error, 'TAKEN');
});

test('تعارض: ميعاد بيبدأ قبل الحجز ونهايته داخلة فيه', () => {
  assert.equal(book(dbWithLongBooking(), { start: at(14, 45) }).error, 'TAKEN');
});

test('تعارض: خدمة طويلة بتغطي حجز قصير كله', () => {
  const db = createFixtureDb();
  book(db, { serviceId: 2, start: at(15, 15) });
  assert.equal(book(db, { serviceId: 3, start: at(15) }).error, 'TAKEN');
});

test('مسموح: الميعاد بيبدأ أول ما اللي قبله يخلص', () => {
  assert.ok(book(dbWithLongBooking(), { start: at(15, 45) }).ok);
});

test('مسموح: الميعاد بيخلص أول ما اللي بعده يبدأ', () => {
  assert.ok(book(dbWithLongBooking(), { start: at(14, 30) }).ok);
});

test('مسموح: نفس الميعاد مع حلاق تاني', () => {
  assert.ok(book(dbWithLongBooking(), { barberId: 2 }).ok);
});

test('مسموح: الميعاد يتحجز تاني بعد الإلغاء، ومايرجعش للقديم', () => {
  const db = createFixtureDb();
  const { appointment } = book(db);
  assert.ok(booking.cancelBooking(db, appointment.code, '01000000000', NOW).ok);
  assert.ok(book(db).ok);
  assert.equal(booking.changeStatus(db, appointment.id, 'confirmed').error, 'TAKEN');
});

test('أي حلاق: بيختار حلاق فاضي، ولما الكل مشغول يرفض بـ TAKEN حتى لو أحدهم إجازة', () => {
  const db = createFixtureDb();
  db.daysOff.push({ date: FRIDAY, barberId: 1, reason: '' });
  const chosen = [1, 2].map((n) => book(db, { barberId: 'any', phone: `0100000000${n}` }).appointment.barberId);
  assert.deepEqual([...chosen].sort(), [2, 3]);
  assert.equal(book(db, { barberId: 'any', phone: '01000000009' }).error, 'TAKEN');
});

test('حد أقصى للحجوزات المفتوحة لنفس الرقم', () => {
  const db = createFixtureDb();
  const first = book(db, { start: at(14) });
  const second = book(db, { start: at(16) });
  assert.ok(first.ok);
  assert.ok(second.ok);
  const third = book(db, { start: at(18) });
  assert.equal(third.error, 'TOO_MANY_BOOKINGS');

  // إلغاء حجز يسمح بحجز جديد
  assert.ok(booking.cancelBooking(db, first.appointment.code, '01000000000', NOW).ok);
  assert.ok(book(db, { start: at(18) }).ok);
});

test('الوقت الفايت مرفوض', () => {
  const today = '2026-12-24';
  assert.equal(book(createFixtureDb(), { date: today, start: at(13) }).error, 'PAST');
  assert.ok(book(createFixtureDb(), { date: today, start: at(13, 15) }).ok);
  assert.equal(book(createFixtureDb(), { date: '2026-12-23' }).error, 'PAST');
});

test('مواعيد العمل: الخدمة لازم تخلص قبل الإغلاق، ودعم السهر بعد نص الليل', () => {
  assert.equal(book(createFixtureDb(), { start: at(11, 45) }).error, 'OUT_OF_HOURS');
  assert.equal(book(createFixtureDb(), { start: at(23, 45) }).error, 'OUT_OF_HOURS');
  assert.ok(book(createFixtureDb(), { start: at(23, 30) }).ok);
  assert.equal(book(createFixtureDb(), { start: at(15, 10) }).error, 'OUT_OF_HOURS');

  // شفت يمتد بعد نص الليل حتى 2:00 صباح اليوم التالي (26 * 60 = 1560)
  const db = createFixtureDb();
  const week = db.workingHours.map((d) => ({ ...d }));
  week[5] = { isClosed: false, open: at(12), close: at(26) }; // الجمعة للسبت 2 ص
  assert.ok(admin.saveHours(db, week).ok);

  const afterMidnight = time.fromCairo('2026-12-26', 0, 30); // السبت 12:30 ص بتوقيت القاهرة
  assert.equal(booking.currentBusinessDate(db, afterMidnight), '2026-12-25');
  assert.equal(booking.checkSlot(db, request({ date: '2026-12-25', start: at(24, 15) }), afterMidnight), 'PAST');
  assert.equal(booking.checkSlot(db, request({ date: '2026-12-25', start: at(24, 45) }), afterMidnight), null);
  assert.equal(booking.checkSlot(db, request({ date: '2026-12-25', start: at(25, 45) }), afterMidnight), 'OUT_OF_HOURS');

  // تداخل ساعات السهر مع فتح اليوم التالي مرفوض
  week[5] = { isClosed: false, open: at(12), close: at(28) }; // 4 ص
  week[6] = { isClosed: false, open: at(3), close: at(20) }; // 3 ص
  assert.equal(admin.saveHours(db, week).error, 'HOURS_OVERLAP');
});

test('الإجازات: الأسبوعية، والصالون كله، وحلاق واحد', () => {
  assert.equal(book(createFixtureDb(), { date: '2026-12-28' }).error, 'DAY_OFF');
  const db = createFixtureDb();
  db.daysOff.push({ date: FRIDAY, barberId: 1 });
  assert.equal(book(db).error, 'DAY_OFF');
  assert.ok(book(db, { barberId: 2 }).ok);
  db.daysOff.push({ date: FRIDAY, barberId: null });
  assert.equal(book(db, { barberId: 3 }).error, 'DAY_OFF');
  assert.deepEqual(booking.availableSlots(db, request({ barberId: 'any' }), NOW), []);
});

test('حد الـ 14 يوم والتاريخ الغلط', () => {
  assert.equal(book(createFixtureDb(), { date: time.addDays('2026-12-24', 15) }).error, 'TOO_FAR');
  assert.equal(book(createFixtureDb(), { date: '2026-12-32' }).error, 'DATE');
});

test('الموبايل والاسم', () => {
  for (const phone of ['0100000000', '010000000000', '02000000000', '01abc000000']) {
    assert.equal(book(createFixtureDb(), { phone }).error, 'PHONE');
  }
  assert.equal(book(createFixtureDb(), { phone: '٠١٠ ٠٠٠٠-٠٠٠٠' }).appointment.phone, '01000000000');
  assert.equal(book(createFixtureDb(), { name: ' ' }).error, 'NAME');
});

test('12 ساعة وتوقيت Africa/Cairo', () => {
  assert.equal(time.format12(at(12)), '12:00 م');
  assert.equal(time.format12(at(24)), '12:00 ص');
  assert.equal(time.format12(at(25, 30), { markOvernight: true }), '1:30 ص (بعد نص الليل)');
  assert.equal(time.format12(at(21, 5)), '9:05 م');

  // 22:30 UTC on Dec 24 is 00:30 Dec 25 in Africa/Cairo (UTC+2)
  const utcLate = new Date(Date.UTC(2026, 11, 24, 22, 30, 0));
  assert.equal(time.toDateKey(utcLate), '2026-12-25');
  assert.equal(time.minutesOfDay(utcLate), 30);
});

test('لوحة الإدارة: التحقق من الخدمة والحلاق والإجازات وساعات العمل والقروش', () => {
  const db = createFixtureDb();
  const base = { name: 'صبغة', durationMin: 30, pricePiasters: 9000 };
  assert.ok(admin.saveService(db, base).ok);
  assert.equal(admin.saveService(db, base).error, 'DUPLICATE');
  assert.equal(admin.saveService(db, { ...base, name: 'حمام زيت', durationMin: 7 }).error, 'DURATION');
  assert.equal(admin.saveService(db, { ...base, name: 'حمام زيت', pricePiasters: null }).error, 'PRICE');
  assert.equal(admin.saveService(db, { ...base, name: 'حمام زيت', pricePiasters: -100 }).error, 'PRICE');

  const { appointment } = book(db);
  admin.saveService(db, { id: 1, name: 'قص شعر', durationMin: 60, pricePiasters: 20000 });
  assert.equal(appointment.pricePiasters, 10000);
  assert.equal(appointment.duration, 30);

  assert.equal(admin.addDayOff(db, { date: FRIDAY, barberId: null }, NOW).affected.length, 1);
  assert.equal(admin.addDayOff(db, { date: FRIDAY, barberId: null }, NOW).error, 'OFF_EXISTS');
  assert.equal(admin.addDayOff(db, { date: '2026-12-01', barberId: null }, NOW).error, 'OFF_PAST');

  const week = db.workingHours.map((d) => ({ ...d }));
  week[5] = { isClosed: false, open: at(18), close: at(18) };
  assert.equal(admin.saveHours(db, week).error, 'HOURS');
});

test('الكاشير والمخزن والتقارير والعملاء بالقروش', () => {
  const db = createFixtureDb();
  db.products.push({ id: 1, name: 'واكس', pricePiasters: 9050, costPiasters: 5025, stock: 2, minStock: 1, isActive: true });
  const { appointment } = book(db);
  booking.changeStatus(db, appointment.id, 'done');

  const sale = {
    appointmentId: appointment.id,
    barberId: 1,
    services: [[1, 1]],
    products: [[1, 2]],
    discountPiasters: 3000,
    payment: 'cash',
  };
  const created = shop.createSale(db, sale, NOW);
  assert.equal(created.ok, true);
  // 10000 + 2 * 9050 - 3000 = 25100 piasters (251 EGP)
  assert.equal(created.sale.totalPiasters, 25100);
  assert.equal(db.products[0].stock, 0);
  assert.equal(shop.createSale(db, { barberId: 1, services: [[1, 1]], products: [[1, 1]], payment: 'cash' }, NOW).error, 'STOCK');
  assert.equal(booking.changeStatus(db, appointment.id, 'confirmed').error, 'SOLD');

  assert.ok(shop.addExpense(db, { title: 'كهرباء', category: 'كهرباء ومياه', amountPiasters: 5000 }, NOW).ok);
  const rep = shop.report(db, '2026-12-24', '2026-12-25');
  assert.equal(rep.incomePiasters, 25100);
  assert.equal(rep.goodsPiasters, 10050);
  assert.equal(rep.spentPiasters, 5000);
  assert.equal(rep.profitPiasters, 10050);

  const cust = shop.customers(db);
  assert.equal(cust[0].phone, '01000000000');
  assert.equal(cust[0].totalSpentPiasters, 25100);

  assert.equal(shop.voidSale(db, created.sale.id, { reason: '' }, NOW).error, 'VOID_REASON');
  assert.ok(shop.voidSale(db, created.sale.id, { reason: 'مرتجع اختبار' }, NOW).ok);
  assert.equal(db.products[0].stock, 2);
});

test('الطلب الخاص: القبول بيعمل حجز بسعر العميل وملاحظة الرد ومرة واحدة بس', () => {
  const db = createFixtureDb();
  const created = requests.createRequest(db, request({ details: 'تدريج واطي', pricePiasters: 13000 }), NOW);
  assert.ok(created.ok);
  const answered = requests.answerRequest(db, created.request.id, true, NOW, 'تم التأكيد');
  assert.ok(answered.ok);
  assert.equal(db.appointments[0].pricePiasters, 13000);
  assert.equal(db.appointments[0].source, 'request');
  assert.equal(answered.request.replyNote, 'تم التأكيد');
  assert.equal(requests.answerRequest(db, created.request.id, false, NOW).error, 'ANSWERED');
});

test('التحقق من دوال validation والقروش', () => {
  assert.equal(validation.normalizePhone('٠١٠ ١٢٣٤-٥٦٧٨'), '01012345678');
  assert.equal(validation.isValidName('أحمد'), true);
  assert.equal(validation.egpToPiasters('100.5'), 10050);
  assert.equal(validation.egpToPiasters('٠١٥.٢٥'), 1525);
  assert.ok(Number.isNaN(validation.egpToPiasters('10.123')));
  assert.ok(Number.isNaN(validation.parsePiasters(null)));
  assert.ok(Number.isNaN(validation.parsePiasters('')));
  assert.equal(validation.formatMoney(10050), '100.5 ج.م');
  assert.equal(validation.formatMoney(10000), '100 ج.م');
});
