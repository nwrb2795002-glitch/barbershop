(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.time) require('./time.js');
    if (!Salon.validation) require('./validation.js');
  }

  const { time, validation } = Salon;
  const { fail } = validation;
  const MAX_CLOSE_MIN = 30 * 60; // Up to 6:00 AM next day (1800)
  const nextId = (rows) => rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  function checkName(rows, id, name) {
    if (name.length < 2 || name.length > 40) return 'ITEM_NAME';
    return rows.some((row) => row.id !== id && row.name === name) ? 'DUPLICATE' : null;
  }

  function upsert(rows, id, values) {
    const existing = rows.find((row) => row.id === id);
    if (existing) return Object.assign(existing, values);
    const row = { id: nextId(rows), ...values };
    rows.push(row);
    return row;
  }

  function saveService(db, { id = null, name, durationMin, pricePiasters, isActive = true }) {
    const clean = validation.cleanName(name);
    const nameError = checkName(db.services, id, clean);
    if (nameError) return fail(nameError);
    const duration = validation.parseNumber(durationMin);
    if (!Number.isInteger(duration) || duration < 5 || duration > 240 || duration % 5) return fail('DURATION');
    const amount = validation.parsePiasters(pricePiasters);
    if (!validation.isValidPiasters(amount, 0, 10000000)) return fail('PRICE');
    const service = upsert(db.services, id, {
      name: clean,
      durationMin: duration,
      pricePiasters: amount,
      isActive: Boolean(isActive),
    });
    return { ok: true, service };
  }

  function saveBarber(db, {
    id = null,
    name,
    specialty = '',
    isActive = true,
    bufferMin = null,
    payModel = undefined,
    commissionPct = undefined,
    productCommissionPct = undefined,
    fixedSalaryPiasters = undefined,
    chairRentPiasters = undefined,
    chairRentPeriod = undefined,
  }) {
    const clean = validation.cleanName(name);
    const nameError = checkName(db.barbers, id, clean);
    if (nameError) return fail(nameError);
    const cleanSpecialty = validation.cleanName(specialty).slice(0, 60);
    let cleanBuffer = null;
    if (bufferMin !== null && bufferMin !== undefined && bufferMin !== '') {
      const b = Number(bufferMin);
      if (!Number.isInteger(b) || b < 0 || b > 60) return fail('NUMBER');
      cleanBuffer = b;
    }
    const existing = db.barbers.find((row) => row.id === id);

    const nextModel = payModel ?? existing?.payModel ?? 'commission';
    if (!['commission', 'salary', 'chair_rent'].includes(nextModel)) return fail('PAY_MODEL_INVALID');
    const nextComm = commissionPct !== undefined ? Number(commissionPct) : (existing?.commissionPct ?? 50);
    const nextProdComm = productCommissionPct !== undefined ? Number(productCommissionPct) : (existing?.productCommissionPct ?? 0);
    const nextSalary = fixedSalaryPiasters !== undefined ? validation.parsePiasters(fixedSalaryPiasters) : (existing?.fixedSalaryPiasters ?? 0);
    const nextRent = chairRentPiasters !== undefined ? validation.parsePiasters(chairRentPiasters) : (existing?.chairRentPiasters ?? 0);
    const nextPeriod = chairRentPeriod ?? existing?.chairRentPeriod ?? 'daily';
    if (!Number.isInteger(nextComm) || nextComm < 0 || nextComm > 100) return fail('PAY_MODEL_INVALID');
    if (!Number.isInteger(nextProdComm) || nextProdComm < 0 || nextProdComm > 100) return fail('PAY_MODEL_INVALID');
    if (!validation.isValidPiasters(nextSalary, 0, 100000000)) return fail('PAY_MODEL_INVALID');
    if (!validation.isValidPiasters(nextRent, 0, 100000000)) return fail('PAY_MODEL_INVALID');
    if (!['daily', 'weekly', 'monthly'].includes(nextPeriod)) return fail('PAY_MODEL_INVALID');

    const barber = upsert(db.barbers, id, {
      name: clean,
      specialty: cleanSpecialty,
      isActive: Boolean(isActive),
      bufferMin: bufferMin === undefined && existing ? existing.bufferMin : cleanBuffer,
      payModel: nextModel,
      commissionPct: nextComm,
      productCommissionPct: nextProdComm,
      fixedSalaryPiasters: nextSalary,
      chairRentPiasters: nextRent,
      chairRentPeriod: nextPeriod,
    });
    return { ok: true, barber };
  }

  function saveBarberServiceOverride(db, { barberId, serviceId, durationMin = null, pricePiasters = null, isAvailable = true }) {
    if (!db.barbers.some((b) => b.id === Number(barberId))) return fail('BARBER');
    if (!db.services.some((s) => s.id === Number(serviceId))) return fail('SERVICE');

    let dur = null;
    if (durationMin !== null && durationMin !== undefined && durationMin !== '') {
      dur = validation.parseNumber(durationMin);
      if (!Number.isInteger(dur) || dur < 5 || dur > 240 || dur % 5) return fail('DURATION');
    }
    let price = null;
    if (pricePiasters !== null && pricePiasters !== undefined && pricePiasters !== '') {
      price = validation.parsePiasters(pricePiasters);
      if (!validation.isValidPiasters(price, 0, 10000000)) return fail('PRICE');
    }

    if (!Array.isArray(db.barberServices)) db.barberServices = [];
    const idx = db.barberServices.findIndex((x) => x.barberId === Number(barberId) && x.serviceId === Number(serviceId));
    const entry = {
      barberId: Number(barberId),
      serviceId: Number(serviceId),
      durationMin: dur,
      pricePiasters: price,
      isAvailable: Boolean(isAvailable),
    };
    if (idx === -1) db.barberServices.push(entry);
    else db.barberServices[idx] = entry;
    return { ok: true, entry };
  }

  function saveBarberHours(db, barberId, week) {
    if (!db.barbers.some((b) => b.id === Number(barberId))) return fail('BARBER');
    if (!Array.isArray(week) || week.length !== 7) return fail('HOURS');
    const invalid = week.some((day) => {
      if (day.isClosed) return false;
      return (
        !Number.isInteger(day.open) ||
        !Number.isInteger(day.close) ||
        day.open < 0 ||
        day.open >= 1440 ||
        day.close > MAX_CLOSE_MIN ||
        !(day.close > day.open)
      );
    });
    if (invalid) return fail('HOURS');
    if (!Array.isArray(db.barberWorkingHours)) db.barberWorkingHours = [];
    db.barberWorkingHours = db.barberWorkingHours.filter((h) => h.barberId !== Number(barberId));
    week.forEach((d, weekday) => {
      db.barberWorkingHours.push({
        barberId: Number(barberId),
        weekday,
        isClosed: Boolean(d.isClosed),
        open: d.open,
        close: d.close,
      });
    });
    return { ok: true };
  }

  function addBarberBreak(db, { barberId, weekday = null, date = null, startMin, endMin, label = 'راحة' }) {
    if (!db.barbers.some((b) => b.id === Number(barberId))) return fail('BARBER');
    const sMin = Number(startMin);
    const eMin = Number(endMin);
    if (!Number.isInteger(sMin) || !Number.isInteger(eMin) || sMin < 0 || eMin > MAX_CLOSE_MIN || !(eMin > sMin)) {
      return fail('BREAK_INVALID');
    }
    if (date !== null && date !== '' && !time.isValidDateKey(date)) return fail('DATE');
    if (weekday !== null && weekday !== '' && (!Number.isInteger(Number(weekday)) || Number(weekday) < 0 || Number(weekday) > 6)) {
      return fail('BREAK_INVALID');
    }
    if (!date && (weekday === null || weekday === '')) return fail('BREAK_INVALID');

    if (!Array.isArray(db.barberBreaks)) db.barberBreaks = [];
    const brk = {
      id: nextId(db.barberBreaks),
      barberId: Number(barberId),
      weekday: date ? null : Number(weekday),
      date: date || null,
      startMin: sMin,
      endMin: eMin,
      label: validation.cleanName(label || 'راحة').slice(0, 40) || 'راحة',
    };
    db.barberBreaks.push(brk);
    return { ok: true, brk };
  }

  function removeBarberBreak(db, breakId) {
    if (!Array.isArray(db.barberBreaks)) return fail('NOT_FOUND');
    const exists = db.barberBreaks.some((b) => b.id === Number(breakId));
    if (!exists) return fail('NOT_FOUND');
    db.barberBreaks = db.barberBreaks.filter((b) => b.id !== Number(breakId));
    return { ok: true };
  }

  const affectedBy = (db, { date, barberId }) =>
    db.appointments.filter(
      (a) => (a.status === 'confirmed' || a.status === 'pending_deposit') && a.date === date && (barberId === null || a.barberId === barberId),
    );

  function addDayOff(db, { date, barberId = null, reason = '' }, now) {
    if (!time.isValidDateKey(date)) return fail('DATE');
    if (date < time.toDateKey(now)) return fail('OFF_PAST');
    if (db.daysOff.some((off) => off.date === date && off.barberId === barberId)) return fail('OFF_EXISTS');
    db.daysOff.push({ date, barberId, reason: String(reason || '').trim().slice(0, 60) });
    return { ok: true, affected: affectedBy(db, { date, barberId }) };
  }

  function removeDayOff(db, { date, barberId = null }) {
    db.daysOff = db.daysOff.filter((off) => !(off.date === date && off.barberId === barberId));
    return { ok: true };
  }

  function saveHours(db, week) {
    if (!Array.isArray(week) || week.length !== 7) return fail('HOURS');
    const invalid = week.some((day) => {
      if (day.isClosed) return false;
      return (
        !Number.isInteger(day.open) ||
        !Number.isInteger(day.close) ||
        day.open < 0 ||
        day.open >= 1440 ||
        day.close > MAX_CLOSE_MIN ||
        !(day.close > day.open)
      );
    });
    if (invalid) return fail('HOURS');

    for (let d = 0; d < 7; d += 1) {
      const day = week[d];
      const next = week[(d + 1) % 7];
      if (!day.isClosed && day.close > 1440 && !next.isClosed && day.close - 1440 > next.open) {
        return fail('HOURS_OVERLAP');
      }
    }

    db.workingHours = week.map(({ isClosed, open, close }) => ({ isClosed: Boolean(isClosed), open, close }));
    return { ok: true };
  }

  function daySummary(appointments, queueEntries = []) {
    const count = (status) => appointments.filter((a) => a.status === status);
    const active = appointments.filter((a) => ['pending_deposit', 'confirmed', 'in_progress', 'done'].includes(a.status));
    const total = (rows) => rows.reduce((sum, a) => sum + (a.pricePiasters || 0), 0);
    const activeQueue = queueEntries.filter((q) => ['waiting', 'called', 'in_progress', 'done'].includes(q.status));
    const doneQueue = queueEntries.filter((q) => q.status === 'done');
    return {
      booked: active.length,
      done: count('done').length,
      noShow: count('no_show').length + queueEntries.filter((q) => q.status === 'no_show').length,
      queueActive: queueEntries.filter((q) => ['waiting', 'called', 'in_progress'].includes(q.status)).length,
      queueDone: doneQueue.length,
      expectedPiasters: total(active) + total(activeQueue),
      earnedPiasters: total(count('done')) + total(doneQueue),
    };
  }

  Salon.admin = {
    MAX_CLOSE_MIN,
    saveService,
    saveBarber,
    saveBarberServiceOverride,
    saveBarberHours,
    addBarberBreak,
    removeBarberBreak,
    addDayOff,
    removeDayOff,
    affectedBy,
    saveHours,
    daySummary,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.admin;
  }
})(globalThis);
