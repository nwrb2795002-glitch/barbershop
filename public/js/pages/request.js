(function (Salon) {
  const BADGES = { pending: 'confirmed', accepted: 'done', rejected: 'cancelled' };

  function renderRequestCard(db, r, actions) {
    const { el, money, longDate } = Salon.ui;
    const { time, requests } = Salon;
    const barber = db.barbers.find((b) => b.id === r.barberId)?.name || '';
    const service = db.services.find((s) => s.id === r.serviceId)?.name || '';
    return el('div', { class: 'sheet booking-card' },
      el('h2', {}, `${money(r.pricePiasters)} `, el('span', { class: `status status-${BADGES[r.status]}` }, requests.REQUEST_STATUSES[r.status])),
      el('p', {}, r.details),
      r.photo && el('img', { class: 'haircut', src: r.photo, alt: 'صورة الحلقة المطلوبة' }),
      el('p', { class: 'hint' }, `${r.name}، ${service} مع ${barber}، ${longDate(r.date)} ${time.format12(r.start, { markOvernight: true })}`),
      r.payReference && el('p', { class: 'hint' }, r.status === 'rejected'
        ? `المبلغ هيترجعلك على ${Salon.pay.METHODS[r.payMethod]}`
        : `مدفوع ${money(r.pricePiasters)} • ${Salon.pay.METHODS[r.payMethod]} • عملية ${r.payReference}`),
      r.code && el('p', { class: 'hint' }, `كود الطلب ${r.code}${r.bookingCode ? ` • رقم الحجز ${r.bookingCode}` : ''}`),
      r.replyNote && el('p', { class: 'notice' }, `رد الحلاق: ${r.replyNote}`),
      actions);
  }

  Salon.renderRequestCard = renderRequestCard;

  Salon.pages.request = async () => {
    const { $, el, applySalonBranding, renderErrorState, saveRecent, loadRecent } = Salon.ui;
    const { time, booking, validation, api } = Salon;

    const pub = await api.get('/api/public');
    if (!pub.ok) {
      renderErrorState(pub.message);
      return;
    }
    if (!pub.setupCompleted || !pub.data) {
      location.replace('/?page=setup');
      return;
    }

    let db = pub.data;
    applySalonBranding(db.salon);

    const form = $('#request-form');
    const { barber, service, date, start, photo, phone } = form.elements;
    const option = (value, text) => el('option', { value: String(value) }, text);

    barber.replaceChildren(...db.barbers.filter((b) => b.isActive).map((b) => option(b.id, b.name)));
    service.replaceChildren(...db.services.filter((s) => s.isActive).map((s) => option(s.id, s.name)));

    const now = new Date();
    const minDate = booking.currentBusinessDate(db, now);
    date.min = minDate;
    date.max = time.addDays(time.toDateKey(now), booking.maxDaysOf(db));
    date.value = minDate;

    function fillTimes() {
      const slots = booking.availableSlots(db, {
        barberId: Number(barber.value),
        serviceId: Number(service.value),
        date: date.value,
      }, new Date());
      start.replaceChildren(
        ...(slots.length ? slots.map((s) => option(s, time.format12(s, { markOvernight: true }))) : [option('', 'مفيش مواعيد')]),
      );
    }

    [barber, service, date].forEach((control) => control.addEventListener('change', fillTimes));
    fillTimes();

    const submitButton = form.querySelector('button[type="submit"]');
    let payBox = null;
    function renderPayBox() {
      const amount = validation.egpToPiasters(form.elements.price.value || '0');
      const method = Salon.pay.selected(form);
      payBox?.remove();
      payBox = null;
      if (!Number.isInteger(amount) || amount <= 0) return;
      payBox = Salon.pay.box(amount);
      submitButton.before(payBox);
      payBox.querySelector(`input[value="${method}"]`).click();
    }
    form.elements.price.addEventListener('input', renderPayBox);

    async function loadTrackedRequests(extraQuery = null) {
      const items = loadRecent('salon-recent-requests');
      if (extraQuery) items.unshift(extraQuery);
      if (!items.length) {
        $('#my-requests').replaceChildren();
        return;
      }
      const res = await api.post('/api/requests/lookup', { items });
      if (!res.ok) return;
      $('#my-requests').replaceChildren(...res.requests.map((r) => renderRequestCard(db, r)));
    }

    $('#request-lookup-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const qCode = validation.toLatinDigits($('#req-lookup-code').value).trim();
      const qPhone = validation.normalizePhone($('#req-lookup-phone').value);
      $('#req-lookup-error').textContent = '';
      if (!qCode) {
        $('#req-lookup-error').textContent = 'اكتب كود الطلب.';
        return;
      }
      if (!validation.isValidPhone(qPhone)) {
        $('#req-lookup-error').textContent = validation.MESSAGES.PHONE;
        return;
      }
      const res = await api.post('/api/requests/lookup', { code: qCode, phone: qPhone });
      if (!res.ok || !res.requests.length) {
        $('#req-lookup-error').textContent = res.message || 'مفيش طلب بالكود والموبايل ده.';
        return;
      }
      saveRecent('salon-recent-requests', { code: qCode, phone: qPhone });
      await loadTrackedRequests();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const error = $('#request-error');
      const saved = $('#request-saved');
      error.textContent = '';
      saved.textContent = '';

      let picture = '';
      try {
        if (photo.files[0]) picture = await Salon.ui.shrinkImage(photo.files[0], 700, 0.72);
      } catch {
        error.textContent = 'الملف ده مش صورة، اختار صورة تانية.';
        return;
      }

      const submitBtn = form.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      const result = await Salon.pay.processing(() => api.post('/api/requests', {
        name: form.elements.name.value,
        phone: phone.value,
        barberId: Number(barber.value),
        serviceId: Number(service.value),
        date: date.value,
        start: Number(start.value || -1),
        details: form.elements.details.value,
        pricePiasters: validation.egpToPiasters(form.elements.price.value),
        photoData: picture,
        payMethod: Salon.pay.selected(form),
      }));
      submitBtn.disabled = false;

      if (!result.ok) {
        error.textContent = result.message;
        return;
      }

      saveRecent('salon-recent-requests', { code: result.request.code, phone: result.request.phone });
      saved.textContent = `تم الدفع وطلبك اتبعت للحلاق بكود ${result.request.code}. تابع الرد من تحت.`;
      form.elements.details.value = '';
      form.elements.price.value = '';
      photo.value = '';
      renderPayBox();
      const freshPub = await api.get('/api/public');
      if (freshPub.ok && freshPub.data) db = freshPub.data;
      fillTimes();
      await loadTrackedRequests();
    });

    await loadTrackedRequests();
    api.subscribe(async () => {
      const freshPub = await api.get('/api/public');
      if (freshPub.ok && freshPub.data) {
        db = freshPub.data;
        fillTimes();
      }
      await loadTrackedRequests();
    });
  };
})(globalThis.Salon);
