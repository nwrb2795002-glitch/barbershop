(function (Salon) {
  Salon.pages['my-bookings'] = async () => {
    const { $, el, summaryRows, definitionList, statusBadge, applySalonBranding, renderErrorState, loadRecent } = Salon.ui;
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

    let query = null;

    function renderRecentChips() {
      const items = loadRecent('salon-recent-bookings');
      if (!items.length) {
        $('#recent-bookings').replaceChildren();
        return;
      }
      $('#recent-bookings').replaceChildren(
        ...items.map((item) =>
          el('button', {
            type: 'button',
            class: 'quick-chip',
            onclick: () => {
              $('#code').value = item.code;
              $('#phone').value = item.phone;
              query = { code: item.code, phone: item.phone };
              show();
            },
          }, `${item.code}${item.customerName ? ` • ${item.customerName}` : ''}`),
        ),
      );
    }

    function rescheduleEditor(appointment) {
      const now = new Date();
      const minDate = booking.currentBusinessDate(db, now);
      const maxDate = time.addDays(time.toDateKey(now), booking.maxDaysOf(db));
      const dIn = el('input', { type: 'date', value: appointment.date, min: minDate, max: maxDate });
      const tSel = el('select', {});
      const err = el('p', { class: 'error', role: 'alert' });
      const svcIds = Array.isArray(appointment.serviceIds) && appointment.serviceIds.length
        ? appointment.serviceIds
        : [appointment.serviceId];

      function fillTimes() {
        const slots = booking.availableSlots(db, {
          barberId: appointment.barberId,
          serviceIds: svcIds,
          date: dIn.value,
        }, new Date(), appointment.id);
        tSel.replaceChildren(
          ...(slots.length ? slots.map((s) => el('option', { value: String(s) }, time.format12(s, { markOvernight: true }))) : [el('option', { value: '' }, 'مفيش مواعيد')]),
        );
      }
      dIn.addEventListener('change', fillTimes);
      fillTimes();

      const form = el('form', { class: 'editor', noValidate: true, style: 'margin-top:var(--space-3)' },
        el('div', { class: 'day-name' }, 'تعديل ميعاد الحجز'),
        el('div', { class: 'field' }, el('label', {}, 'اليوم الجديد', dIn)),
        el('div', { class: 'field' }, el('label', {}, 'الساعة الجديدة', tSel)),
        el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'احفظ الميعاد الجديد'),
        err);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        const res = await api.post('/api/bookings/reschedule', {
          code: query.code,
          phone: query.phone,
          date: dIn.value,
          start: Number(tSel.value || -1),
        });
        if (!res.ok) { err.textContent = res.message; return; }
        const fresh = await api.get('/api/public');
        if (fresh.ok && fresh.data) db = fresh.data;
        await show('تم تعديل ميعاد الحجز بنجاح.');
      });
      return form;
    }

    async function show(message = '') {
      if (!query) return;
      $('#error').textContent = '';
      const res = await api.get(`/api/bookings/lookup?code=${encodeURIComponent(query.code)}&phone=${encodeURIComponent(query.phone)}`);
      if (!res.ok) {
        $('#result').replaceChildren();
        $('#error').textContent = res.message;
        return;
      }
      const { appointment, canCancel, canReschedule, review, canReview } = res;
      const rows = summaryRows(db, appointment);
      if (appointment.notes) rows.push(['ملاحظات', appointment.notes]);

      const actionButtons = [];
      if (canCancel) {
        actionButtons.push(
          el('button', { type: 'button', class: 'btn btn-danger', onclick: () => $('#confirm-cancel').showModal() }, 'إلغاء الحجز'),
        );
      }
      actionButtons.push(
        el('button', { type: 'button', class: 'btn btn-outline', onclick: () => print() }, 'اطبع'),
      );

      $('#result').replaceChildren(
        el('div', { class: 'sheet booking-card' },
          message && el('p', { class: 'notice' }, message),
          el('h2', { tabIndex: -1 }, `حجز رقم ${appointment.code} `, statusBadge(appointment.status)),
          definitionList(rows),
          db.salon.cancellationPolicy && el('p', { class: 'hint' }, db.salon.cancellationPolicy),
          canReschedule && rescheduleEditor(appointment),
          Salon.ui.renderReviewBox({
            existingReview: review || null,
            canReview: Boolean(canReview),
            payloadBase: { code: query.code, phone: query.phone },
            onSaved: () => show('شكراً على تقييمك!'),
          }),
          el('div', { class: 'actions' }, actionButtons)),
      );
      $('#result h2').focus();
    }

    $('#search').addEventListener('submit', async (event) => {
      event.preventDefault();
      query = { code: $('#code').value, phone: $('#phone').value };
      $('#error').textContent = '';
      if (!validation.toLatinDigits(query.code).trim()) {
        $('#error').textContent = 'اكتب رقم الحجز.';
        $('#result').replaceChildren();
        return;
      }
      if (!validation.isValidPhone(query.phone)) {
        $('#error').textContent = validation.MESSAGES.PHONE;
        $('#result').replaceChildren();
        return;
      }
      await show();
    });

    $('#confirm-cancel form').addEventListener('submit', async (event) => {
      if (event.submitter?.value !== 'cancel' || !query) return;
      const res = await api.post('/api/bookings/cancel', query);
      if (res.ok) {
        setTimeout(() => show('اتلغى الحجز.'));
      } else {
        $('#error').textContent = res.message;
      }
    });

    renderRecentChips();
    api.subscribe(async () => {
      const fresh = await api.get('/api/public');
      if (fresh.ok && fresh.data) db = fresh.data;
      if (query) show();
    });
  };
})(globalThis.Salon);
