(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.validation) require('./validation.js');
    if (!Salon.booking) require('./booking.js');
  }

  const { validation, booking } = Salon;
  const { fail } = validation;

  const REQUEST_STATUSES = { pending: 'مستني رد الحلاق', accepted: 'مقبول', rejected: 'مرفوض' };

  function newRequestCode(db) {
    let code;
    do {
      code = String(Math.floor(100000 + Math.random() * 900000));
    } while (db.requests.some((r) => r.code === code));
    return code;
  }

  function createRequest(db, input, now) {
    if (!validation.isValidName(input.name)) return fail('NAME');
    if (!validation.isValidPhone(input.phone)) return fail('PHONE');
    const details = String(input.details ?? '').trim();
    if (details.length < 5 || details.length > 500) return fail('DETAILS');
    const pricePiasters = validation.parsePiasters(input.pricePiasters);
    if (!validation.isValidPiasters(pricePiasters, 100, 10000000)) return fail('OFFER');

    const error = booking.checkSlot(db, input, now);
    if (error) return fail(error);

    const request = {
      id: db.requests.reduce((max, r) => Math.max(max, r.id), 0) + 1,
      code: newRequestCode(db),
      customerUserId: input.customerUserId ? Number(input.customerUserId) : null,
      name: validation.cleanName(input.name),
      phone: validation.normalizePhone(input.phone),
      barberId: input.barberId,
      serviceId: input.serviceId,
      date: input.date,
      start: input.start,
      details,
      pricePiasters,
      photo: input.photo || '',
      payMethod: booking.PAY_METHODS.has(input.payMethod) ? input.payMethod : '',
      payReference: booking.PAY_METHODS.has(input.payMethod) ? booking.newPayReference() : '',
      status: 'pending',
      replyNote: '',
      appointmentId: null,
      bookingCode: '',
    };
    db.requests.push(request);
    return { ok: true, request };
  }

  function answerRequest(db, id, accept, now, replyNote = '') {
    const request = db.requests.find((r) => r.id === id);
    if (!request) return fail('NOT_FOUND');
    if (request.status !== 'pending') return fail('ANSWERED');
    const cleanNote = String(replyNote || '').trim().slice(0, 250);
    if (accept) {
      const result = booking.createBooking(db, {
        ...request,
        customerUserId: request.customerUserId ?? null,
        source: 'request',
        notes: request.details,
        pricePiasters: request.pricePiasters,
        skipOpenCap: true,
        skipDeposit: true,
      }, now);
      if (!result.ok) return result;
      request.appointmentId = result.appointment.id;
      request.bookingCode = result.appointment.code;
      request.code = request.code || result.appointment.code;
    }
    request.status = accept ? 'accepted' : 'rejected';
    request.replyNote = cleanNote;
    return { ok: true, request };
  }

  Salon.requests = {
    REQUEST_STATUSES,
    createRequest,
    answerRequest,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.requests;
  }
})(globalThis);
