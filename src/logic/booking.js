(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.time) require('./time.js');
    if (!Salon.validation) require('./validation.js');
  }

  const { time, validation } = Salon;
  const { fail } = validation;

  const SLOT_STEP = 15;
  const MAX_DAYS_AHEAD = 14;
  const MAX_OPEN_BOOKINGS = 2;
  const ANY_BARBER = 'any';
  const STATUSES = {
    pending_deposit: 'مستني العربون',
    confirmed: 'مؤكد',
    in_progress: 'شغال دلوقتي',
    done: 'تم',
    cancelled: 'ملغي',
    no_show: 'ماحضرش',
  };
  const PAY_METHODS = new Set(['card', 'vodafone_cash', 'instapay']);
  const newPayReference = () => `TX${Math.floor(10000000 + Math.random() * 90000000)}`;
  const OPEN_STATUSES = new Set(['pending_deposit', 'confirmed', 'in_progress']);

  const slotStepOf = (db) => Number(db.salon?.slotStep) || SLOT_STEP;
  const maxDaysOf = (db) => Number(db.salon?.maxDaysAhead) || MAX_DAYS_AHEAD;
  const maxOpenBookingsOf = (db) => Number(db.salon?.maxOpenBookingsPerPhone) || MAX_OPEN_BOOKINGS;
  const cancelCutoffOf = (db) => {
    const val = db.salon?.cancelCutoffMin;
    return val === undefined || val === null ? 60 : Number(val);
  };

  const findService = (db, id) => db.services.find((s) => s.id === id && s.isActive);
  const activeBarbers = (db) => db.barbers.filter((b) => b.isActive);

  const overlaps = (startA, lengthA, startB, lengthB) =>
    startA < startB + lengthB && startB < startA + lengthA;

  const isDayOff = (db, date, barberId = null) =>
    db.daysOff.some((off) => off.date === date && (off.barberId === null || off.barberId === barberId));

  function hoursFor(db, date, barberId = null) {
    const day = time.weekday(date);
    const salonHours = db.workingHours[day];
    if (!salonHours || salonHours.isClosed) return null;
    if (barberId && Array.isArray(db.barberWorkingHours)) {
      const custom = db.barberWorkingHours.find((h) => h.barberId === barberId && h.weekday === day);
      if (custom) {
        if (custom.isClosed) return null;
        const open = Math.max(salonHours.open, custom.open);
        const close = Math.min(salonHours.close, custom.close);
        return close > open ? { open, close } : null;
      }
    }
    return salonHours;
  }

  function breaksFor(db, date, barberId) {
    if (!barberId || !Array.isArray(db.barberBreaks)) return [];
    const day = time.weekday(date);
    return db.barberBreaks.filter(
      (b) => b.barberId === barberId && (b.date === date || (b.date === null && b.weekday === day)),
    );
  }

  function bufferFor(db, barberId = null) {
    if (barberId) {
      const barber = db.barbers.find((b) => b.id === barberId);
      if (barber && Number.isInteger(barber.bufferMin) && barber.bufferMin >= 0) {
        return barber.bufferMin;
      }
    }
    return Math.max(0, Number(db.salon?.bufferMin) || 0);
  }

  /**
   * Resolve ordered unique service IDs into per-barber effective durations and prices.
   */
  function normalizeServiceIds(input) {
    const raw = Array.isArray(input?.serviceIds) && input.serviceIds.length
      ? input.serviceIds
      : (input?.serviceId ? [input.serviceId] : []);
    const seen = new Set();
    const ids = [];
    for (const val of raw) {
      const n = Number(val);
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        ids.push(n);
      }
    }
    return ids;
  }

  function resolveServices(db, serviceIds, barberId = null) {
    if (!Array.isArray(serviceIds) || !serviceIds.length) return { ok: false, error: 'SERVICE' };
    const items = [];
    let totalDuration = 0;
    let totalPricePiasters = 0;

    for (const sid of serviceIds) {
      const svc = findService(db, sid);
      if (!svc) return { ok: false, error: 'SERVICE' };

      const custom = barberId && barberId !== ANY_BARBER && Array.isArray(db.barberServices)
        ? db.barberServices.find((bs) => bs.barberId === barberId && bs.serviceId === sid)
        : null;
      if (custom && custom.isAvailable === false) {
        return { ok: false, error: 'SERVICE' };
      }

      const durationMin = custom?.durationMin ?? svc.durationMin;
      const pricePiasters = custom?.pricePiasters ?? svc.pricePiasters;
      items.push({
        serviceId: svc.id,
        serviceName: svc.name,
        durationMin,
        pricePiasters,
      });
      totalDuration += durationMin;
      totalPricePiasters += pricePiasters;
    }

    return { ok: true, items, totalDuration, totalPricePiasters };
  }

  /**
   * Resolve the active Cairo business date, accounting for shifts extending past midnight.
   */
  function currentBusinessDate(db, now) {
    const today = time.toDateKey(now);
    const yesterday = time.addDays(today, -1);
    const yHours = isDayOff(db, yesterday) ? null : hoursFor(db, yesterday);
    if (yHours && yHours.close > 1440 && time.minutesOfDay(now) + 1440 < yHours.close) {
      return yesterday;
    }
    return today;
  }

  /**
   * Convert a wall-clock Date into minutes relative to a given businessDate.
   */
  function minutesOnBusinessDate(businessDate, now) {
    return time.nowEpochMin(now) - time.dayNumber(businessDate) * 1440;
  }

  const isPast = (date, start, now) =>
    time.slotEpochMin(date, start) <= time.nowEpochMin(now);

  function hasBreakConflict(db, { barberId, date, start, duration }) {
    const breaks = breaksFor(db, date, barberId);
    return breaks.some((b) => overlaps(start, duration, b.startMin, b.endMin - b.startMin));
  }

  function hasConflict(db, { barberId, date, start, duration }, ignoreId = null, now = null) {
    const buf = bufferFor(db, barberId);
    const apptHit = db.appointments.some((a) => {
      if (a.id === ignoreId) return false;
      if (a.status === 'cancelled' || a.status === 'no_show') return false;
      if (a.barberId !== barberId || a.date !== date) return false;
      return overlaps(start, duration + buf, a.start, a.duration + buf);
    });
    if (apptHit) return true;
    if (hasBreakConflict(db, { barberId, date, start, duration })) return true;

    if (now && Salon.queue && date === currentBusinessDate(db, now)) {
      const qSchedule = Salon.queue.scheduleForBarber(db, barberId, date, now);
      const qHit = qSchedule.items.some((q) =>
        overlaps(start, duration + buf, q.estimatedStart, q.duration + buf),
      );
      if (qHit) return true;
    }
    return false;
  }

  function checkDate(db, date, now) {
    if (!time.isValidDateKey(date)) return 'DATE';
    const minDate = currentBusinessDate(db, now);
    if (date < minDate) return 'PAST';
    if (date > time.addDays(time.toDateKey(now), maxDaysOf(db))) return 'TOO_FAR';
    if (!hoursFor(db, date) || isDayOff(db, date)) return 'DAY_OFF';
    return null;
  }

  function checkSlot(db, input, now, ignoreId = null) {
    const serviceIds = normalizeServiceIds(input);
    const barberId = input.barberId;
    if (!activeBarbers(db).some((b) => b.id === barberId)) return 'BARBER';
    const resolved = resolveServices(db, serviceIds, barberId);
    if (!resolved.ok) return resolved.error;

    const { date, start } = input;
    const dateError = checkDate(db, date, now);
    if (dateError) return dateError;
    if (isDayOff(db, date, barberId)) return 'DAY_OFF';

    const barberHours = hoursFor(db, date, barberId);
    if (!barberHours) return 'DAY_OFF';
    if (isPast(date, start, now)) return 'PAST';

    const { open, close } = barberHours;
    const step = slotStepOf(db);
    const salonHours = hoursFor(db, date);
    const onGrid = Number.isInteger(start) && (start - salonHours.open) % step === 0;
    if (!onGrid || start < open || start + resolved.totalDuration > close) return 'OUT_OF_HOURS';

    const slot = { barberId, date, start, duration: resolved.totalDuration };
    return hasConflict(db, slot, ignoreId, now) ? 'TAKEN' : null;
  }

  const barbersToTry = (db, barberId) =>
    barberId === ANY_BARBER ? activeBarbers(db).map((b) => b.id) : [barberId];

  const freeBarbers = (db, request, now, ignoreId = null) =>
    barbersToTry(db, request.barberId).filter((id) => !checkSlot(db, { ...request, barberId: id }, now, ignoreId));

  function availableSlots(db, request, now, ignoreId = null) {
    if (checkDate(db, request.date, now)) return [];
    const salonHours = hoursFor(db, request.date);
    const step = slotStepOf(db);
    const slots = [];
    for (let start = salonHours.open; start < salonHours.close; start += step) {
      if (freeBarbers(db, { ...request, start }, now, ignoreId).length) slots.push(start);
    }
    return slots;
  }

  function leastBusy(db, barberIds, date) {
    const load = (id) =>
      db.appointments
        .filter((a) => a.barberId === id && a.date === date && a.status !== 'cancelled' && a.status !== 'no_show')
        .reduce((total, a) => total + a.duration, 0) +
      (Array.isArray(db.queueEntries)
        ? db.queueEntries
          .filter((q) => q.barberId === id && q.businessDate === date && ['waiting', 'called', 'in_progress'].includes(q.status))
          .reduce((total, q) => total + q.duration, 0)
        : 0);
    return [...barberIds].sort((a, b) => load(a) - load(b))[0];
  }

  function newCode(db) {
    let code;
    do {
      code = String(Math.floor(100000 + Math.random() * 900000));
    } while (db.appointments.some((a) => a.code === code));
    return code;
  }

  const nextId = (rows) => rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  function countOpenBookingsForPhone(db, phone, now) {
    const cleanPhone = validation.normalizePhone(phone);
    return db.appointments.filter(
      (a) =>
        a.phone === cleanPhone &&
        OPEN_STATUSES.has(a.status) &&
        !isPast(a.date, a.start + a.duration, now),
    ).length;
  }

  function computeDepositRequirement(db, phone, totalPiasters, source = 'online') {
    if (source === 'walkin') return 0;
    const cleanPhone = validation.normalizePhone(phone);
    const profile = Array.isArray(db.customerProfiles)
      ? db.customerProfiles.find((p) => p.phone === cleanPhone)
      : null;
    const noShows = profile?.noShowCount || 0;
    const threshold = Number(db.salon?.noShowDepositThreshold) || 0;
    const always = Boolean(db.salon?.requireDepositAlways);
    if (!always && !(threshold > 0 && noShows >= threshold)) return 0;

    const depType = db.salon?.depositType === 'fixed' ? 'fixed' : 'percent';
    const depVal = Number(db.salon?.depositValue) || 0;
    if (depVal <= 0 || totalPiasters <= 0) return 0;
    if (depType === 'fixed') return Math.min(totalPiasters, depVal);
    return Math.min(totalPiasters, Math.max(100, Math.round((totalPiasters * Math.min(100, depVal)) / 100)));
  }

  function adjustCustomerNoShow(db, phone, name, delta, now) {
    if (!phone) return;
    if (!Array.isArray(db.customerProfiles)) db.customerProfiles = [];
    const cleanPhone = validation.normalizePhone(phone);
    let prof = db.customerProfiles.find((p) => p.phone === cleanPhone);
    const nowIso = now ? now.toISOString() : new Date().toISOString();
    if (!prof) {
      prof = {
        phone: cleanPhone,
        name: name || '',
        userId: null,
        noShowCount: 0,
        lateCancelCount: 0,
        loyaltyStamps: 0,
        notes: '',
        updatedAt: nowIso,
      };
      db.customerProfiles.push(prof);
    }
    prof.noShowCount = Math.max(0, (prof.noShowCount || 0) + delta);
    if (name && !prof.name) prof.name = name;
    prof.updatedAt = nowIso;
  }

  function notifyWaitlistForSlot(db, appointment, now) {
    if (!Array.isArray(db.waitlistEntries) || !Array.isArray(db.notifications)) return;
    const matching = db.waitlistEntries.filter(
      (w) =>
        w.status === 'waiting' &&
        w.date === appointment.date &&
        (w.barberId === null || w.barberId === appointment.barberId),
    );
    if (!matching.length) return;
    const barber = db.barbers.find((b) => b.id === appointment.barberId)?.name || '';
    const preview = matching.slice(0, 5).map((w) => ({ id: w.id, name: w.customerName, phone: w.phone }));
    const body = `اتفتح ميعاد مع ${barber} يوم ${appointment.date} الساعة ${time.format12(appointment.start)}. فيه ${matching.length} في قائمة الانتظار: ${preview.map((p) => `${p.name} (${p.phone})`).join('، ')}`;
    const nowIso = now ? now.toISOString() : new Date().toISOString();

    for (const role of ['admin', 'cashier']) {
      db.notifications.push({
        id: nextId(db.notifications),
        targetRole: role,
        targetUserId: null,
        kind: 'waitlist_slot_opened',
        title: 'ميعاد فاضي وقائمة انتظار مطابقة',
        body,
        meta: {
          date: appointment.date,
          start: appointment.start,
          barberId: appointment.barberId,
          waitlistIds: matching.map((m) => m.id),
          matches: preview,
        },
        isRead: false,
        createdAt: nowIso,
      });
    }
  }

  function createBooking(db, input, now) {
    if (!validation.isValidName(input.name)) return fail('NAME');
    if (!validation.isValidPhone(input.phone)) return fail('PHONE');

    const serviceIds = normalizeServiceIds(input);
    const source = ['online', 'walkin', 'request'].includes(input.source) ? input.source : 'online';
    const cleanPhone = validation.normalizePhone(input.phone);

    if (source !== 'walkin' && !input.skipOpenCap) {
      if (countOpenBookingsForPhone(db, cleanPhone, now) >= maxOpenBookingsOf(db)) {
        return fail('TOO_MANY_BOOKINGS');
      }
    }

    const free = freeBarbers(db, { ...input, serviceIds }, now);
    if (!free.length) {
      const candidates = barbersToTry(db, input.barberId);
      if (!candidates.length) return fail('BARBER');
      const errors = candidates.map((id) => checkSlot(db, { ...input, serviceIds, barberId: id }, now)).filter(Boolean);
      const priority = ['SERVICE', 'BARBER', 'DATE', 'PAST', 'TOO_FAR', 'TAKEN', 'OUT_OF_HOURS', 'DAY_OFF'];
      const chosen = priority.find((code) => errors.includes(code)) || errors[0] || 'BARBER';
      return fail(chosen);
    }

    const assignedBarberId = leastBusy(db, free, input.date);
    const resolved = resolveServices(db, serviceIds, assignedBarberId);
    if (!resolved.ok) return fail(resolved.error);

    const notes = String(input.notes || '').trim().slice(0, 250);
    const customPiasters = input.pricePiasters !== undefined && input.pricePiasters !== null && input.pricePiasters !== ''
      ? validation.parsePiasters(input.pricePiasters)
      : NaN;
    const finalPricePiasters = Number.isInteger(customPiasters) && customPiasters >= 0
      ? customPiasters
      : resolved.totalPricePiasters;

    const depositRequiredPiasters = input.skipDeposit
      ? 0
      : computeDepositRequirement(db, cleanPhone, finalPricePiasters, source);

    const depositMethod = depositRequiredPiasters > 0 && ['vodafone_cash', 'instapay'].includes(input.depositMethod)
      ? input.depositMethod
      : '';
    const depositRef = depositMethod ? String(input.depositReference || '').trim().slice(0, 60) : '';
    const status = depositRequiredPiasters > 0 ? 'pending_deposit' : 'confirmed';
    const depositStatus = depositRequiredPiasters > 0
      ? (depositMethod && depositRef ? 'pending_verification' : 'none')
      : 'none';

    const appointment = {
      id: nextId(db.appointments),
      code: newCode(db),
      customerUserId: input.customerUserId ? Number(input.customerUserId) : null,
      customerName: validation.cleanName(input.name),
      phone: cleanPhone,
      barberId: assignedBarberId,
      serviceId: resolved.items[0].serviceId,
      serviceIds: resolved.items.map((i) => i.serviceId),
      services: resolved.items,
      date: input.date,
      start: input.start,
      duration: resolved.totalDuration,
      pricePiasters: finalPricePiasters,
      notes,
      source,
      status,
      depositRequiredPiasters,
      depositMethod,
      depositReference: depositRef,
      depositProofPath: input.depositProofPath || '',
      depositStatus,
      depositVerifiedBy: null,
      depositVerifiedAt: '',
      startedAt: '',
      startedAtMin: null,
      completedAt: '',
      cancelledAt: '',
      cancelReason: '',
      rescheduledCount: 0,
    };
    const payMethod = PAY_METHODS.has(input.payMethod) ? input.payMethod : '';
    if (payMethod && finalPricePiasters > 0) {
      Object.assign(appointment, {
        status: 'confirmed',
        depositRequiredPiasters: finalPricePiasters,
        depositMethod: payMethod,
        depositReference: input.payReference || newPayReference(),
        depositStatus: 'verified',
        depositVerifiedAt: now.toISOString(),
      });
    }
    db.appointments.push(appointment);
    return { ok: true, appointment };
  }

  function findBooking(db, code, phone) {
    const wantedCode = validation.toLatinDigits(code).trim();
    const wantedPhone = validation.normalizePhone(phone);
    return db.appointments.find((a) => a.code === wantedCode && a.phone === wantedPhone);
  }

  function minutesUntilStart(appointment, now) {
    return time.slotEpochMin(appointment.date, appointment.start) - time.nowEpochMin(now);
  }

  function canSelfModify(appointment, db, now) {
    if (!['confirmed', 'pending_deposit'].includes(appointment.status)) return false;
    const cutoff = cancelCutoffOf(db);
    return minutesUntilStart(appointment, now) >= cutoff && !isPast(appointment.date, appointment.start, now);
  }

  const canCancel = (appointment, now, db = null) =>
    ['confirmed', 'pending_deposit'].includes(appointment.status) &&
    !isPast(appointment.date, appointment.start, now) &&
    (!db || minutesUntilStart(appointment, now) >= cancelCutoffOf(db));

  function cancelBooking(db, code, phone, now, { reason = '', bypassCutoff = false } = {}) {
    const appointment = findBooking(db, code, phone);
    if (!appointment) return fail('NOT_FOUND');
    if (!['confirmed', 'pending_deposit'].includes(appointment.status) || isPast(appointment.date, appointment.start, now)) {
      return fail('CANNOT_CANCEL');
    }
    if (!bypassCutoff && minutesUntilStart(appointment, now) < cancelCutoffOf(db)) {
      return fail('CANCEL_CUTOFF');
    }
    appointment.status = 'cancelled';
    appointment.cancelledAt = now.toISOString();
    appointment.cancelReason = String(reason || '').trim().slice(0, 200);
    notifyWaitlistForSlot(db, appointment, now);
    return { ok: true, appointment };
  }

  function rescheduleBooking(db, id, { date, start, barberId = null }, now, { isStaff = false } = {}) {
    const appointment = db.appointments.find((a) => a.id === id);
    if (!appointment) return fail('NOT_FOUND');
    if (!['confirmed', 'pending_deposit'].includes(appointment.status)) return fail('CANNOT_RESCHEDULE');
    if (!isStaff && !canSelfModify(appointment, db, now)) return fail('CANCEL_CUTOFF');

    const serviceIds = Array.isArray(appointment.serviceIds) && appointment.serviceIds.length
      ? appointment.serviceIds
      : [appointment.serviceId];
    const requestedBarber = barberId === ANY_BARBER ? ANY_BARBER : (barberId ? Number(barberId) : appointment.barberId);
    const free = freeBarbers(db, { barberId: requestedBarber, serviceIds, date, start }, now, appointment.id);
    if (!free.length) {
      const candidates = barbersToTry(db, requestedBarber);
      if (!candidates.length) return fail('BARBER');
      const errors = candidates.map((bId) => checkSlot(db, { barberId: bId, serviceIds, date, start }, now, appointment.id)).filter(Boolean);
      const priority = ['SERVICE', 'BARBER', 'DATE', 'PAST', 'TOO_FAR', 'TAKEN', 'OUT_OF_HOURS', 'DAY_OFF'];
      return fail(priority.find((c) => errors.includes(c)) || errors[0] || 'TAKEN');
    }

    const oldSnapshot = { date: appointment.date, start: appointment.start, barberId: appointment.barberId };
    const chosenBarber = free.includes(appointment.barberId) && requestedBarber === appointment.barberId
      ? appointment.barberId
      : leastBusy(db, free, date);
    const resolved = resolveServices(db, serviceIds, chosenBarber);
    if (!resolved.ok) return fail(resolved.error);

    appointment.barberId = chosenBarber;
    appointment.date = date;
    appointment.start = start;
    appointment.duration = resolved.totalDuration;
    if (appointment.source !== 'request') {
      appointment.pricePiasters = resolved.totalPricePiasters;
      appointment.services = resolved.items;
    }
    appointment.rescheduledCount = (appointment.rescheduledCount || 0) + 1;

    if (oldSnapshot.date !== date || oldSnapshot.start !== start || oldSnapshot.barberId !== chosenBarber) {
      notifyWaitlistForSlot(db, oldSnapshot, now);
    }
    return { ok: true, appointment };
  }

  function changeStatus(db, id, status, now = new Date()) {
    const appointment = db.appointments.find((a) => a.id === id);
    if (!appointment) return fail('NOT_FOUND');
    if (!Object.hasOwn(STATUSES, status)) return fail('STATUS');
    if (db.sales?.some((s) => !s.isVoided && s.appointmentId === id)) return fail('SOLD');

    const prevStatus = appointment.status;
    if (prevStatus === status) return { ok: true, appointment };

    const revived = (prevStatus === 'cancelled' || prevStatus === 'no_show') &&
      status !== 'cancelled' &&
      status !== 'no_show';
    if (revived && hasConflict(db, appointment, appointment.id, now)) return fail('TAKEN');

    const nowIso = now.toISOString();
    if (status === 'in_progress') {
      appointment.startedAt = nowIso;
      appointment.startedAtMin = minutesOnBusinessDate(appointment.date, now);
    }
    if (status === 'done') {
      appointment.completedAt = nowIso;
    }
    if (status === 'cancelled') {
      appointment.cancelledAt = nowIso;
      notifyWaitlistForSlot(db, appointment, now);
    }
    if (status === 'no_show' && prevStatus !== 'no_show') {
      adjustCustomerNoShow(db, appointment.phone, appointment.customerName, 1, now);
      notifyWaitlistForSlot(db, appointment, now);
    } else if (prevStatus === 'no_show' && status !== 'no_show') {
      adjustCustomerNoShow(db, appointment.phone, appointment.customerName, -1, now);
    }

    appointment.status = status;
    return { ok: true, appointment };
  }

  Salon.booking = {
    SLOT_STEP,
    MAX_DAYS_AHEAD,
    MAX_OPEN_BOOKINGS,
    ANY_BARBER,
    STATUSES,
    OPEN_STATUSES,
    slotStepOf,
    maxDaysOf,
    maxOpenBookingsOf,
    cancelCutoffOf,
    overlaps,
    isDayOff,
    hoursFor,
    breaksFor,
    bufferFor,
    normalizeServiceIds,
    resolveServices,
    currentBusinessDate,
    minutesOnBusinessDate,
    isPast,
    hasBreakConflict,
    hasConflict,
    checkDate,
    checkSlot,
    availableSlots,
    countOpenBookingsForPhone,
    computeDepositRequirement,
    PAY_METHODS,
    newPayReference,
    adjustCustomerNoShow,
    notifyWaitlistForSlot,
    createBooking,
    findBooking,
    canSelfModify,
    canCancel,
    cancelBooking,
    rescheduleBooking,
    changeStatus,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.booking;
  }
})(globalThis);
