(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.time) require('./time.js');
    if (!Salon.validation) require('./validation.js');
    if (!Salon.booking) require('./booking.js');
  }

  const { time, validation, booking } = Salon;
  const { fail } = validation;

  const QUEUE_STATUSES = {
    waiting: 'في الطابور',
    called: 'جه دوره',
    in_progress: 'على الكرسي',
    done: 'خلص',
    cancelled: 'اتلغى',
    no_show: 'ماحضرش',
  };

  const ACTIVE_QUEUE_STATUSES = new Set(['waiting', 'called', 'in_progress']);

  function activeBlockersForBarber(db, barberId, date, nowMin) {
    const buf = booking.bufferFor(db, barberId);
    const blockers = [];

    for (const brk of booking.breaksFor(db, date, barberId)) {
      blockers.push({ start: brk.startMin, end: brk.endMin, isBreak: true });
    }

    for (const a of db.appointments) {
      if (a.barberId !== barberId || a.date !== date) continue;
      if (a.status === 'cancelled' || a.status === 'no_show' || a.status === 'done') continue;
      if (a.status === 'in_progress') {
        const started = a.startedAtMin ?? a.start;
        const end = Math.max(nowMin, started + a.duration) + buf;
        blockers.push({ start: started, end, isAppointment: true });
      } else {
        blockers.push({ start: a.start, end: a.start + a.duration + buf, isAppointment: true });
      }
    }

    return blockers.sort((a, b) => a.start - b.start);
  }

  function findEarliestFit(cursor, duration, buf, blockers) {
    let start = cursor;
    for (const blk of blockers) {
      if (blk.end <= start) continue;
      const neededEnd = start + duration + (blk.isAppointment ? buf : 0);
      if (neededEnd <= blk.start) break;
      start = Math.max(start, blk.end);
    }
    return start;
  }

  /**
   * Project walk-in queue entries onto a barber's unified schedule for a businessDate
   * without displacing any scheduled appointments or breaks.
   */
  function scheduleForBarber(db, barberId, businessDate, now) {
    const barber = db.barbers.find((b) => b.id === barberId && b.isActive);
    const hours = booking.hoursFor(db, businessDate, barberId);
    const dayOff = booking.isDayOff(db, businessDate, barberId);
    if (!barber || !hours || dayOff) {
      return { barberId, isWorking: false, hours: null, items: [], nextFreeMin: null };
    }

    const nowMin = booking.minutesOnBusinessDate(businessDate, now);
    const buf = booking.bufferFor(db, barberId);
    const blockers = activeBlockersForBarber(db, barberId, businessDate, nowMin);

    const activeQueue = (db.queueEntries || [])
      .filter((q) => q.barberId === barberId && q.businessDate === businessDate && ACTIVE_QUEUE_STATUSES.has(q.status))
      .sort((a, b) => {
        const rank = (s) => (s === 'in_progress' ? 0 : s === 'called' ? 1 : 2);
        return rank(a.status) - rank(b.status) || a.dailyNumber - b.dailyNumber || a.id - b.id;
      });

    let cursor = Math.max(nowMin, hours.open);
    const items = [];
    let waitingAhead = 0;

    for (const q of activeQueue) {
      let estStart;
      let estEnd;
      if (q.status === 'in_progress') {
        const started = q.startedAtMin ?? q.joinedAtMin;
        estStart = started;
        estEnd = Math.max(nowMin, started + q.duration);
        cursor = Math.max(cursor, estEnd + buf);
      } else {
        estStart = findEarliestFit(Math.max(cursor, q.joinedAtMin), q.duration, buf, blockers);
        estEnd = estStart + q.duration;
        cursor = estEnd + buf;
      }

      const waitMinutes = q.status === 'in_progress' ? 0 : Math.max(0, estStart - nowMin);
      items.push({
        ...q,
        positionAhead: q.status === 'in_progress' ? 0 : waitingAhead,
        estimatedStart: estStart,
        estimatedEnd: estEnd,
        waitMinutes,
        fitsBeforeClose: estEnd <= hours.close,
      });

      if (q.status === 'waiting' || q.status === 'called') {
        waitingAhead += 1;
      }
    }

    return {
      barberId,
      isWorking: true,
      hours,
      items,
      nextFreeMin: cursor,
    };
  }

  function scheduleAllBarbers(db, now) {
    const businessDate = booking.currentBusinessDate(db, now);
    const byBarber = new Map();
    const allItems = [];

    for (const b of db.barbers.filter((x) => x.isActive)) {
      const sched = scheduleForBarber(db, b.id, businessDate, now);
      byBarber.set(b.id, sched);
      allItems.push(...sched.items);
    }

    allItems.sort((a, b) => a.estimatedStart - b.estimatedStart || a.dailyNumber - b.dailyNumber);
    return { businessDate, byBarber, items: allItems };
  }

  function newTicketCode(db, businessDate) {
    const sameDay = (db.queueEntries || []).filter((q) => q.businessDate === businessDate);
    const dailyNumber = sameDay.reduce((max, q) => Math.max(max, q.dailyNumber), 0) + 1;
    let ticketCode;
    do {
      ticketCode = `Q${String(Math.floor(1000 + Math.random() * 9000))}`;
    } while ((db.queueEntries || []).some((q) => q.ticketCode === ticketCode));
    return { dailyNumber, ticketCode };
  }

  /**
   * Estimate joining the queue for a specific barber or 'any' barber.
   */
  function previewQueueJoin(db, { barberId = booking.ANY_BARBER, serviceIds }, now) {
    const businessDate = booking.currentBusinessDate(db, now);
    const nowMin = booking.minutesOnBusinessDate(businessDate, now);
    const candidates = barberId === booking.ANY_BARBER
      ? db.barbers.filter((b) => b.isActive).map((b) => b.id)
      : [Number(barberId)];

    const options = [];
    for (const bId of candidates) {
      const sched = scheduleForBarber(db, bId, businessDate, now);
      if (!sched.isWorking) continue;
      const resolved = booking.resolveServices(db, serviceIds, bId);
      if (!resolved.ok) continue;

      const buf = booking.bufferFor(db, bId);
      const blockers = activeBlockersForBarber(db, bId, businessDate, nowMin);
      const cursor = Math.max(nowMin, sched.hours.open, sched.nextFreeMin ?? 0);
      const estStart = findEarliestFit(cursor, resolved.totalDuration, buf, blockers);
      const estEnd = estStart + resolved.totalDuration;
      if (estEnd <= sched.hours.close) {
        options.push({
          barberId: bId,
          resolved,
          estimatedStart: estStart,
          estimatedEnd: estEnd,
          waitMinutes: Math.max(0, estStart - nowMin),
          aheadCount: sched.items.length,
        });
      }
    }

    if (!options.length) return fail('QUEUE_CLOSED');
    options.sort((a, b) => a.estimatedStart - b.estimatedStart || a.aheadCount - b.aheadCount);
    return { ok: true, businessDate, best: options[0], options };
  }

  function joinQueue(db, input, now) {
    if (!validation.isValidName(input.name)) return fail('NAME');
    const cleanPhone = input.phone ? validation.normalizePhone(input.phone) : '';
    if (cleanPhone && !validation.isValidPhone(cleanPhone)) return fail('PHONE');

    const serviceIds = booking.normalizeServiceIds(input);
    if (!serviceIds.length) return fail('SERVICE');

    const requestedAny = input.barberId === booking.ANY_BARBER || !input.barberId;
    const preview = previewQueueJoin(db, {
      barberId: requestedAny ? booking.ANY_BARBER : Number(input.barberId),
      serviceIds,
    }, now);
    if (!preview.ok) return preview;

    if (!Array.isArray(db.queueEntries)) db.queueEntries = [];
    const chosen = preview.best;
    const { businessDate } = preview;
    const nowMin = booking.minutesOnBusinessDate(businessDate, now);
    const { dailyNumber, ticketCode } = newTicketCode(db, businessDate);
    const nextId = db.queueEntries.reduce((max, row) => Math.max(max, row.id), 0) + 1;

    const entry = {
      id: nextId,
      ticketCode,
      dailyNumber,
      businessDate,
      customerUserId: input.customerUserId ? Number(input.customerUserId) : null,
      customerName: validation.cleanName(input.name),
      phone: cleanPhone,
      barberId: chosen.barberId,
      requestedAny: Boolean(requestedAny),
      serviceIds: chosen.resolved.items.map((i) => i.serviceId),
      services: chosen.resolved.items,
      duration: chosen.resolved.totalDuration,
      pricePiasters: chosen.resolved.totalPricePiasters,
      source: input.source === 'qr' ? 'qr' : 'reception',
      status: 'waiting',
      notes: String(input.notes || '').trim().slice(0, 200),
      joinedAtMin: Math.max(nowMin, 0),
      calledAt: '',
      startedAt: '',
      startedAtMin: null,
      completedAt: '',
      createdAt: now.toISOString(),
    };
    db.queueEntries.push(entry);

    const updatedSched = scheduleForBarber(db, entry.barberId, businessDate, now);
    const projected = updatedSched.items.find((i) => i.id === entry.id) || {
      ...entry,
      positionAhead: updatedSched.items.length - 1,
      estimatedStart: chosen.estimatedStart,
      estimatedEnd: chosen.estimatedEnd,
      waitMinutes: chosen.waitMinutes,
    };

    return { ok: true, entry: projected };
  }

  function changeQueueStatus(db, id, status, now = new Date()) {
    const entry = (db.queueEntries || []).find((q) => q.id === id);
    if (!entry) return fail('QUEUE_NOT_FOUND');
    if (!Object.hasOwn(QUEUE_STATUSES, status)) return fail('STATUS');
    if (db.sales?.some((s) => !s.isVoided && s.queueEntryId === id)) return fail('SOLD');

    const prevStatus = entry.status;
    if (prevStatus === status) return { ok: true, entry };

    const nowIso = now.toISOString();
    if (status === 'called') entry.calledAt = nowIso;
    if (status === 'in_progress') {
      entry.startedAt = nowIso;
      entry.startedAtMin = booking.minutesOnBusinessDate(entry.businessDate, now);
    }
    if (status === 'done') entry.completedAt = nowIso;

    if (status === 'no_show' && prevStatus !== 'no_show' && entry.phone) {
      booking.adjustCustomerNoShow(db, entry.phone, entry.customerName, 1, now);
    } else if (prevStatus === 'no_show' && status !== 'no_show' && entry.phone) {
      booking.adjustCustomerNoShow(db, entry.phone, entry.customerName, -1, now);
    }

    entry.status = status;
    return { ok: true, entry };
  }

  Salon.queue = {
    QUEUE_STATUSES,
    ACTIVE_QUEUE_STATUSES,
    scheduleForBarber,
    scheduleAllBarbers,
    previewQueueJoin,
    joinQueue,
    changeQueueStatus,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.queue;
  }
})(globalThis);
