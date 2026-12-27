(function (Salon) {
  Salon.pages.admin = async () => {
    const {
      $,
      el,
      money,
      longDate,
      statusBadge,
      applySalonBranding,
      renderLoginCard,
      renderPasswordForm,
    } = Salon.ui;
    const { time, booking, queue, admin, validation, api } = Salon;

    let currentUser = null;
    let db = null;

    const authBox = $('#admin-auth');
    const appBox = $('#admin-app');
    const tabs = [...appBox.querySelectorAll('[role="tab"]')];

    const renderShop = Salon.pages.shop({
      getDb: () => db,
      refresh: loadAdminState,
    });

    const barberName = (id) => (id === null ? 'الصالون كله' : db?.barbers.find((b) => b.id === id)?.name || '');
    const serviceName = (id) => db?.services.find((s) => s.id === id)?.name || '';
    const byTime = (a, b) => a.date.localeCompare(b.date) || a.start - b.start;

    function renderVisibleTab() {
      if (!db) return;
      applySalonBranding(db.salon);

      fillSelect($('#barber'), 'كل الحلاقين', '0');
      fillSelect($('#off-barber'), 'الصالون كله', '');

      if (!$('#panel-bookings').hidden) renderBookings();
      renderShop();
      if (!$('#panel-requests').hidden) renderRequestsPanel();
      if (!$('#panel-services').hidden) renderServices();
      if (!$('#panel-off').hidden) renderDaysOff();
      if (!$('#panel-settings').hidden) {
        renderSalonSettings();
        renderBarbers();
        renderHours();
        renderUsers();
        renderPhotosAndReviews();
        renderBackupsBox();
      }
      renderOverview();
    }

    function selectTab(tab) {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        $(`#${item.getAttribute('aria-controls')}`).hidden = !selected;
      }
      renderVisibleTab();
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => selectTab(tab));
      tab.addEventListener('keydown', (event) => {
        const move = { ArrowLeft: 1, ArrowRight: -1 }[event.key];
        if (!move) return;
        const next = tabs[(index + move + tabs.length) % tabs.length];
        next.focus();
        selectTab(next);
      });
    });

    function fillSelect(select, firstLabel, firstValue) {
      const current = select.value;
      select.replaceChildren(
        el('option', { value: firstValue }, firstLabel),
        ...db.barbers.map((b) => el('option', { value: String(b.id) }, b.name)),
      );
      if ([...select.options].some((o) => o.value === current)) select.value = current;
    }

    function renderWalkinForm() {
      const box = $('#walkin-form-box');
      const activeServices = db.services.filter((s) => s.isActive);
      const activeBarbers = db.barbers.filter((b) => b.isActive);
      const minDate = booking.currentBusinessDate(db, new Date());

      const barberSel = el('select', { name: 'barberId' },
        el('option', { value: booking.ANY_BARBER }, 'أي حلاق فاضي'),
        ...activeBarbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const svcChecks = new Map(activeServices.map((s) => [s.id, el('input', { type: 'checkbox', value: String(s.id), checked: s.id === activeServices[0]?.id })]));
      const dateInput = el('input', { type: 'date', name: 'date', value: $('#date').value || minDate, min: minDate });
      const timeSel = el('select', { name: 'start' });
      const nameInput = el('input', { type: 'text', name: 'name', maxLength: 60 });
      const phoneInput = el('input', { type: 'tel', name: 'phone', dir: 'ltr' });
      const notesInput = el('input', { type: 'text', name: 'notes', maxLength: 200 });
      const errorEl = el('p', { class: 'error', role: 'alert' });

      function fillSlots() {
        const bVal = barberSel.value === booking.ANY_BARBER ? booking.ANY_BARBER : Number(barberSel.value);
        const ids = [...svcChecks.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        const slots = ids.length
          ? booking.availableSlots(db, { barberId: bVal, serviceIds: ids, date: dateInput.value }, new Date())
          : [];
        timeSel.replaceChildren(
          ...(slots.length ? slots.map((s) => el('option', { value: String(s) }, time.format12(s, { markOvernight: true }))) : [el('option', { value: '' }, 'مفيش مواعيد')]),
        );
      }

      [barberSel, dateInput].forEach((c) => c.addEventListener('change', fillSlots));
      svcChecks.forEach((b) => b.addEventListener('change', fillSlots));
      fillSlots();

      const form = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' },
          el('label', {}, 'الخدمات',
            el('div', { class: 'nudge', style: 'justify-content:flex-start' },
              activeServices.map((s) => el('label', { class: 'check' }, svcChecks.get(s.id), `${s.name} (${money(s.pricePiasters)})`))))),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', barberSel)),
        el('div', { class: 'field' }, el('label', {}, 'اليوم', dateInput)),
        el('div', { class: 'field' }, el('label', {}, 'الساعة', timeSel)),
        el('div', { class: 'field' }, el('label', {}, 'اسم العميل', nameInput)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل', phoneInput)),
        el('div', { class: 'field grow' }, el('label', {}, 'ملاحظات (اختياري)', notesInput)),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'تسجيل الحجز'),
        errorEl);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorEl.textContent = '';
        const ids = [...svcChecks.entries()].filter(([, b]) => b.checked).map(([id]) => id);
        const res = await api.post('/api/admin/bookings', {
          name: nameInput.value,
          phone: phoneInput.value,
          barberId: barberSel.value,
          serviceIds: ids,
          date: dateInput.value,
          start: Number(timeSel.value || -1),
          notes: notesInput.value,
        });
        if (!res.ok) {
          errorEl.textContent = res.message;
          return;
        }
        $('#date').value = dateInput.value;
        $('#walkin-details').open = false;
        await loadAdminState();
      });

      box.replaceChildren(form);
    }

    function statusSelect(appointment, isBilled) {
      const select = el('select', { 'aria-label': `حالة حجز ${appointment.customerName}`, disabled: isBilled },
        Object.entries(booking.STATUSES).map(([value, label]) => el('option', { value }, label)));
      select.value = appointment.status;
      select.addEventListener('change', async () => {
        const result = await api.patch(`/api/admin/appointments/${appointment.id}/status`, { status: select.value });
        $('#status-error').textContent = result.ok ? '' : result.message;
        await loadAdminState();
        $(`[data-id="${appointment.id}"] select`)?.focus();
      });
      return select;
    }

    function renderBookings() {
      const date = $('#date').value;
      const barberId = Number($('#barber').value);
      const billedIds = new Set(db.sales.map((s) => s.appointmentId).filter(Boolean));
      const rows = db.appointments
        .filter((a) => a.date === date && (!barberId || a.barberId === barberId))
        .sort(byTime);
      const dayQueue = (db.projectedQueue || []).filter((q) => q.businessDate === date && (!barberId || q.barberId === barberId));
      const totals = admin.daySummary(rows, dayQueue);
      $('#day-title').textContent = date ? `الإيراد المتوقع، ${longDate(date)}` : '';
      $('#expected').replaceChildren(money(totals.expectedPiasters));
      $('#summary').replaceChildren(
        ...[[totals.booked, 'حجز'], [totals.queueActive || 0, 'طابور'], [totals.done, 'تم'], [totals.noShow, 'ماحضرش'], [money(totals.earnedPiasters), 'المحصّل']]
          .map(([value, label]) => el('span', {}, el('b', {}, String(value)), label)),
      );

      const sourceLabels = { online: 'أونلاين', walkin: 'مباشر', request: 'طلب خاص' };
      const unreadNotifs = (db.notifications || []).filter((n) => n.targetRole === 'admin' && !n.isRead);
      const pendingDeposits = db.appointments.filter((a) => a.status === 'pending_deposit' && a.depositRequiredPiasters > 0);

      const extras = [];
      if (unreadNotifs.length) {
        extras.push(el('div', { class: 'notice notice-warn' },
          unreadNotifs.map((n) => el('p', {}, el('strong', {}, `${n.title}: `), n.body)),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => { await api.post('/api/admin/notifications/read'); await loadAdminState(); },
          }, 'تمت القراءة')));
      }
      if (pendingDeposits.length) {
        extras.push(el('div', { class: 'sheet', style: 'margin-bottom:var(--space-3)' },
          el('h3', {}, 'عربونات منتظرة تأكيد يدوي'),
          el('ul', { class: 'rows' }, pendingDeposits.map((a) =>
            el('li', { class: 'row' },
              el('div', { class: 'row-time' }, money(a.depositRequiredPiasters), el('small', {}, a.code)),
              el('div', { class: 'row-info' },
                el('p', {}, el('strong', {}, a.customerName)),
                el('p', { class: 'meta' }, `${a.depositMethod || 'لم يُرسل'} ${a.depositReference ? `• مرجع: ${a.depositReference}` : ''} • ${longDate(a.date)} ${time.format12(a.start)}`)),
              el('div', { class: 'row-action' },
                el('button', { type: 'button', class: 'btn btn-small', onclick: async () => { await api.post(`/api/admin/appointments/${a.id}/deposit`, { approve: true }); await loadAdminState(); } }, 'تأكيد'),
                el('button', { type: 'button', class: 'btn btn-danger btn-small', onclick: async () => { await api.post(`/api/admin/appointments/${a.id}/deposit`, { approve: false }); await loadAdminState(); } }, 'رفض')))))));
      }

      const bookingItems = rows.map((a) => {
        const isBilled = billedIds.has(a.id);
        const svcLabel = Array.isArray(a.services) && a.services.length
          ? a.services.map((s) => s.serviceName).join(' + ')
          : serviceName(a.serviceId);
        const waCtx = {
          salonName: db.salon.name,
          customerName: a.customerName,
          barberName: barberName(a.barberId),
          date: a.date,
          start: a.start,
          code: a.code,
          phone: a.phone,
        };
        const waConf = a.status === 'confirmed' ? Salon.ui.waButton('واتساب تأكيد', 'confirm', waCtx) : null;
        const waRem = a.status === 'confirmed' ? Salon.ui.waButton('واتساب تذكير', 'remind', waCtx) : null;
        return el('li', { class: `row${a.status === 'cancelled' ? ' is-cancelled' : ''}`, 'data-id': a.id },
          el('div', { class: 'row-time' }, time.format12(a.start), el('small', {}, `لحد ${time.format12(a.start + a.duration, { markOvernight: true })}`)),
          el('div', { class: 'row-info' },
            el('p', {},
              el('strong', {}, a.customerName),
              ' ',
              statusBadge(a.status),
              ' ',
              el('span', { class: 'status status-neutral' }, sourceLabels[a.source] || 'أونلاين'),
              isBilled && el('span', { class: 'status status-done', style: 'margin-inline-start:4px' }, 'مدفوع')),
            el('p', { class: 'meta' }, `${svcLabel}، مع ${barberName(a.barberId)}، ${money(a.pricePiasters)}`),
            el('p', { class: 'meta' }, el('a', { href: `tel:${a.phone}`, dir: 'ltr' }, a.phone), ` رقم الحجز ${a.code}`),
            a.notes && el('p', { class: 'meta' }, `ملاحظات: ${a.notes}`)),
          el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, waConf, waRem, statusSelect(a, isBilled)));
      });

      const queueItems = dayQueue.map((q) => {
        const svcLabel = (q.services || []).map((s) => s.serviceName).join(' + ');
        const qSel = el('select', {}, Object.entries(queue.QUEUE_STATUSES).map(([k, v]) => el('option', { value: k }, v)));
        qSel.value = q.status;
        qSel.addEventListener('change', async () => {
          await api.patch(`/api/admin/queue/${q.id}/status`, { status: qSel.value });
          await loadAdminState();
        });
        const waQueue = q.phone && ['waiting', 'called'].includes(q.status)
          ? Salon.ui.waButton('واتساب دورك قرب', 'queue_soon', {
              salonName: db.salon.name,
              customerName: q.customerName,
              barberName: barberName(q.barberId),
              ticketCode: q.ticketCode,
              phone: q.phone,
            })
          : null;
        return el('li', { class: 'row' },
          el('div', { class: 'row-time' }, time.format12(q.estimatedStart), el('small', {}, `طابور #${q.dailyNumber}`)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, q.customerName), ' ', el('span', { class: 'status status-confirmed' }, queue.QUEUE_STATUSES[q.status] || q.status)),
            el('p', { class: 'meta' }, `${svcLabel} • مع ${barberName(q.barberId)} • ${money(q.pricePiasters)}`)),
          el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, waQueue, qSel));
      });

      $('#bookings').replaceChildren(
        ...extras.map((node) => el('li', { style: 'list-style:none' }, node)),
        ...(bookingItems.length || queueItems.length
          ? [...bookingItems, ...queueItems]
          : [el('li', { class: 'empty' }, date ? `مفيش حجوزات أو طابور يوم ${longDate(date)}.` : 'اختار يوم.')]),
      );
      renderWalkinForm();
    }

    function renderRequestsPanel() {
      const panel = $('#panel-requests');
      if (panel.hidden) return;
      const err = el('p', { class: 'error', role: 'alert' });
      const list = [...db.requests].reverse();
      const cards = list.map((r) => {
        if (r.status !== 'pending') return Salon.renderRequestCard(db, r);
        const noteInput = el('input', { type: 'text', placeholder: 'ملاحظة للعميل (اختياري)', maxLength: 200 });
        const answer = async (accept) => {
          err.textContent = '';
          const res = await api.post(`/api/admin/requests/${r.id}/answer`, { accept, replyNote: noteInput.value });
          if (res.ok) await loadAdminState();
          else err.textContent = res.message;
        };
        return Salon.renderRequestCard(db, r,
          el('div', {},
            el('div', { class: 'field', style: 'margin-top:var(--space-3)' }, noteInput),
            el('div', { class: 'actions', style: 'margin-top:var(--space-2)' },
              el('button', { type: 'button', class: 'btn', onclick: () => answer(true) }, 'اقبل'),
              el('button', { type: 'button', class: 'btn btn-danger', onclick: () => answer(false) }, 'ارفض'))));
      });
      panel.replaceChildren(err, ...(cards.length ? cards : [el('p', { class: 'empty' }, 'مفيش طلبات خاصة لسه.')]));
    }

    const inputField = (label, props, className = '') =>
      el('div', { class: `field ${className}` }, el('label', {}, label, el('input', props)));

    function editor(item, fields, endpoint, savedBox, transformValues = (v) => v) {
      const error = el('p', { class: 'error', role: 'alert' });
      const active = item && el('input', { type: 'checkbox', checked: item.isActive });
      const form = el('form', { class: 'editor', noValidate: true },
        fields.map((f) => {
          const rawVal = item ? (f.read ? f.read(item) : item[f.key]) : '';
          return inputField(f.label, { type: f.type, value: rawVal !== undefined && rawVal !== null ? String(rawVal) : '', inputMode: f.mode, step: f.step }, f.className);
        }),
        item && el('label', { class: 'check' }, active, 'متاح'),
        el('button', { type: 'submit', class: `btn btn-small${item ? ' btn-outline' : ''}` }, item ? 'احفظ' : 'ضيف'),
        error);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        error.textContent = '';
        const inputs = form.querySelectorAll('.field input');
        const values = Object.fromEntries(fields.map((f, i) => [f.key, inputs[i].value]));
        const payload = transformValues(values);
        const result = await api.post(endpoint, {
          ...payload,
          id: item?.id ?? null,
          isActive: active ? active.checked : true,
        });
        if (!result.ok) {
          error.textContent = result.message;
          return;
        }
        await loadAdminState();
        $(savedBox).textContent = `اتحفظ "${values.name.trim()}".`;
      });
      return form;
    }

    const SERVICE_FIELDS = [
      { key: 'name', label: 'الخدمة', type: 'text', className: 'grow' },
      { key: 'durationMin', label: 'المدة بالدقيقة', type: 'number' },
      { key: 'price', label: 'السعر بالجنيه', type: 'number', step: '0.5', read: (s) => validation.piastersToEgp(s.pricePiasters) },
    ];
    const BARBER_FIELDS = [
      { key: 'name', label: 'اسم الحلاق', type: 'text' },
      { key: 'specialty', label: 'التخصص (اختياري)', type: 'text' },
      { key: 'bufferMin', label: 'فاصل خاص بالدقائق (اختياري)', type: 'number' },
    ];

    function renderServices() {
      const make = (item) => editor(
        item,
        SERVICE_FIELDS,
        '/api/admin/services',
        '#services-saved',
        (v) => ({ name: v.name, durationMin: v.durationMin, pricePiasters: validation.egpToPiasters(v.price) }),
      );

      const ovBarber = el('select', {}, db.barbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const ovService = el('select', {}, db.services.map((s) => el('option', { value: String(s.id) }, s.name)));
      const ovPrice = el('input', { type: 'number', step: '0.5', placeholder: 'اتركه فاضي للسعر الأساسي' });
      const ovDur = el('input', { type: 'number', step: '5', placeholder: 'اتركه فاضي للمدة الأساسية' });
      const ovAvail = el('input', { type: 'checkbox', checked: true });
      const ovErr = el('p', { class: 'error', role: 'alert' });
      const ovForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', ovBarber)),
        el('div', { class: 'field' }, el('label', {}, 'الخدمة', ovService)),
        el('div', { class: 'field' }, el('label', {}, 'سعر مخصص (ج.م)', ovPrice)),
        el('div', { class: 'field' }, el('label', {}, 'مدة مخصصة (د)', ovDur)),
        el('label', { class: 'check' }, ovAvail, 'متاحة عند الحلاق'),
        el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'حفظ تخصيص الحلاق'),
        ovErr);
      ovForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        ovErr.textContent = '';
        const res = await api.post('/api/admin/barber-services', {
          barberId: Number(ovBarber.value),
          serviceId: Number(ovService.value),
          pricePiasters: ovPrice.value !== '' ? validation.egpToPiasters(ovPrice.value) : null,
          durationMin: ovDur.value !== '' ? Number(ovDur.value) : null,
          isAvailable: ovAvail.checked,
        });
        if (!res.ok) { ovErr.textContent = res.message; return; }
        await loadAdminState();
        $('#services-saved').textContent = 'تم حفظ سعر/مدة الخدمة المخصصة للحلاق.';
      });

      const ovRows = (db.barberServices || []).map((ov) =>
        el('li', { class: 'row' },
          el('div', { class: 'row-time' }, barberName(ov.barberId)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, serviceName(ov.serviceId)), !ov.isAvailable && el('span', { class: 'status status-cancelled', style: 'margin-inline-start:6px' }, 'غير متاحة')),
            el('p', { class: 'meta' }, `${ov.pricePiasters !== null ? money(ov.pricePiasters) : 'السعر الأساسي'} • ${ov.durationMin !== null ? `${ov.durationMin} د` : 'المدة الأساسية'}`))));

      $('#services-list').replaceChildren(
        ...db.services.map(make),
        el('h2', { class: 'section' }, 'خدمة جديدة'),
        make(null),
        el('h2', { class: 'section' }, 'سعر ومدة مخصصة لكل حلاق'),
        ovForm,
        el('ul', { class: 'rows' }, ovRows),
      );
    }

    function renderBarbers() {
      const make = (item) => {
        const err = el('p', { class: 'error', role: 'alert' });
        const nameIn = el('input', { type: 'text', value: item?.name || '' });
        const specIn = el('input', { type: 'text', value: item?.specialty || '' });
        const bufIn = el('input', { type: 'number', value: item?.bufferMin ?? '', placeholder: 'افتراضي الصالون' });
        const modelSel = el('select', {},
          el('option', { value: 'commission' }, 'نسبة من الشغل'),
          el('option', { value: 'salary' }, 'مرتب ثابت'),
          el('option', { value: 'chair_rent' }, 'إيجار كرسي'));
        modelSel.value = item?.payModel || 'commission';
        const commIn = el('input', { type: 'number', min: '0', max: '100', value: String(item?.commissionPct ?? 50) });
        const prodCommIn = el('input', { type: 'number', min: '0', max: '100', value: String(item?.productCommissionPct ?? 0) });
        const salaryIn = el('input', { type: 'number', min: '0', step: '10', value: item ? String(validation.piastersToEgp(item.fixedSalaryPiasters || 0)) : '0' });
        const rentIn = el('input', { type: 'number', min: '0', step: '10', value: item ? String(validation.piastersToEgp(item.chairRentPiasters || 0)) : '0' });
        const periodSel = el('select', {},
          el('option', { value: 'daily' }, 'يومي'),
          el('option', { value: 'weekly' }, 'أسبوعي'),
          el('option', { value: 'monthly' }, 'شهري'));
        periodSel.value = item?.chairRentPeriod || 'daily';
        const active = item && el('input', { type: 'checkbox', checked: item.isActive });

        const f = el('form', { class: 'editor', noValidate: true },
          el('div', { class: 'field' }, el('label', {}, 'اسم الحلاق', nameIn)),
          el('div', { class: 'field' }, el('label', {}, 'التخصص', specIn)),
          el('div', { class: 'field' }, el('label', {}, 'فاصل خاص (د)', bufIn)),
          el('div', { class: 'field' }, el('label', {}, 'نظام الحساب', modelSel)),
          el('div', { class: 'field' }, el('label', {}, 'نسبة الخدمات %', commIn)),
          el('div', { class: 'field' }, el('label', {}, 'نسبة المنتجات %', prodCommIn)),
          el('div', { class: 'field' }, el('label', {}, 'مرتب شهري (ج.م)', salaryIn)),
          el('div', { class: 'field' }, el('label', {}, 'إيجار الكرسي (ج.م)', rentIn)),
          el('div', { class: 'field' }, el('label', {}, 'دورية الإيجار', periodSel)),
          item && el('label', { class: 'check' }, active, 'متاح'),
          el('button', { type: 'submit', class: `btn btn-small${item ? ' btn-outline' : ''}` }, item ? 'احفظ' : 'ضيف حلاق'),
          err);

        f.addEventListener('submit', async (e) => {
          e.preventDefault();
          err.textContent = '';
          const res = await api.post('/api/admin/barbers', {
            id: item?.id ?? null,
            name: nameIn.value,
            specialty: specIn.value,
            bufferMin: bufIn.value === '' ? null : Number(bufIn.value),
            payModel: modelSel.value,
            commissionPct: Number(commIn.value),
            productCommissionPct: Number(prodCommIn.value),
            fixedSalaryPiasters: validation.egpToPiasters(salaryIn.value || '0'),
            chairRentPiasters: validation.egpToPiasters(rentIn.value || '0'),
            chairRentPeriod: periodSel.value,
            isActive: active ? active.checked : true,
          });
          if (!res.ok) { err.textContent = res.message; return; }
          await loadAdminState();
          $('#team-saved').textContent = `اتحفظ "${nameIn.value.trim()}".`;
        });
        return f;
      };
      const brkBarber = el('select', {}, db.barbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const brkDay = el('select', {},
        el('option', { value: '' }, 'كل يوم جمعة مثلاً (اختار يوم أسبوعي)'),
        ...time.DAY_NAMES.map((d, idx) => el('option', { value: String(idx) }, `كل ${d}`)));
      const brkDate = el('input', { type: 'date' });
      const brkStart = timeSelect('من', 16 * 60, false);
      const brkEnd = timeSelect('لحد', 16 * 60 + 30, true);
      const brkLabel = el('input', { type: 'text', value: 'بريك غداء', maxLength: 40 });
      const brkErr = el('p', { class: 'error', role: 'alert' });
      const brkForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', brkBarber)),
        el('div', { class: 'field' }, el('label', {}, 'تكرار أسبوعي', brkDay)),
        el('div', { class: 'field' }, el('label', {}, 'أو تاريخ محدد', brkDate)),
        brkStart,
        brkEnd,
        el('div', { class: 'field' }, el('label', {}, 'السبب', brkLabel)),
        el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'إضافة بريك للحلاق'),
        brkErr);
      brkForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        brkErr.textContent = '';
        const res = await api.post('/api/admin/barber-breaks', {
          barberId: Number(brkBarber.value),
          weekday: brkDate.value ? null : brkDay.value,
          date: brkDate.value || null,
          startMin: Number(brkStart.querySelector('select').value),
          endMin: Number(brkEnd.querySelector('select').value),
          label: brkLabel.value,
        });
        if (!res.ok) { brkErr.textContent = res.message; return; }
        await loadAdminState();
        $('#team-saved').textContent = 'تمت إضافة البريك.';
      });

      const brkList = (db.barberBreaks || []).map((b) =>
        el('li', { class: 'row' },
          el('div', { class: 'row-time' }, time.format12(b.startMin), el('small', {}, `لحد ${time.format12(b.endMin)}`)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, barberName(b.barberId)), ` — ${b.label}`),
            el('p', { class: 'meta' }, b.date ? longDate(b.date) : `كل ${time.DAY_NAMES[b.weekday]}`)),
          el('div', { class: 'row-action' }, el('button', {
            type: 'button',
            class: 'btn btn-danger btn-small',
            onclick: async () => { await api.del(`/api/admin/barber-breaks/${b.id}`); await loadAdminState(); },
          }, 'حذف'))));

      $('#barbers-list').replaceChildren(
        ...db.barbers.map(make),
        make(null),
        el('h3', { style: 'margin-top:var(--space-3)' }, 'فترات الراحة (البريك) للحلاقين'),
        brkForm,
        el('ul', { class: 'rows' }, brkList),
      );
    }

    function bookingsCount(n) {
      if (n === 1) return 'فيه حجز مؤكد واحد';
      if (n === 2) return 'فيه حجزين مؤكدين';
      return `فيه ${n} ${n <= 10 ? 'حجوزات مؤكدة' : 'حجز مؤكد'}`;
    }

    function renderDaysOff() {
      const today = booking.currentBusinessDate(db, new Date());
      const upcoming = db.daysOff.filter((off) => off.date >= today).sort((a, b) => a.date.localeCompare(b.date));
      $('#off-list').replaceChildren(
        ...(upcoming.length ? upcoming.map((off) => {
          const affected = admin.affectedBy(db, off).length;
          return el('li', { class: 'row' },
            el('div', { class: 'row-time' }, longDate(off.date)),
            el('div', { class: 'row-info' },
              el('p', {}, el('strong', {}, barberName(off.barberId)), off.reason ? `: ${off.reason}` : ''),
              affected > 0 && el('p', { class: 'error' }, `${bookingsCount(affected)} في اليوم ده، كلّم أصحاب المواعيد.`)),
            el('div', { class: 'row-action' }, el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: async () => {
                await api.del('/api/admin/days-off', off);
                await loadAdminState();
              },
            }, 'شيل الإجازة')));
        }) : [el('li', { class: 'empty' }, 'مفيش إجازات جاية غير الإجازة الأسبوعية.')]),
      );
    }

    function timeSelect(label, value, isClose = false) {
      const options = [];
      const min = isClose ? 6 * 60 + 30 : 6 * 60;
      const max = isClose ? admin.MAX_CLOSE_MIN : 24 * 60 - 30;
      for (let m = min; m <= max; m += 30) {
        options.push(el('option', { value: String(m) }, time.format12(m, { markOvernight: isClose })));
      }
      const select = el('select', {}, options);
      select.value = String(value);
      return el('div', { class: 'field' }, el('label', {}, label, select));
    }

    function renderHours() {
      $('#hours-list').replaceChildren(...db.workingHours.map((hours, day) =>
        el('div', { class: 'editor' },
          el('span', { class: 'day-name' }, time.DAY_NAMES[day]),
          timeSelect(`من (${time.DAY_NAMES[day]})`, hours.open, false),
          timeSelect(`لحد (${time.DAY_NAMES[day]})`, hours.close, true),
          el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: hours.isClosed }), 'إجازة'))));
    }

    function renderSalonSettings() {
      const s = db.salon;
      const err = el('p', { class: 'error', role: 'alert' });
      const stepSel = el('select', { name: 'slotStep' },
        [5, 10, 15, 30].map((v) => el('option', { value: String(v) }, `كل ${v} دقيقة`)));
      stepSel.value = String(s.slotStep || 15);
      const depTypeSel = el('select', { name: 'depositType' },
        el('option', { value: 'percent' }, 'نسبة مئوية (%)'),
        el('option', { value: 'fixed' }, 'مبلغ ثابت (ج.م)'));
      depTypeSel.value = s.depositType || 'percent';
      const depAlwaysCheck = el('input', { type: 'checkbox', name: 'requireDepositAlways', checked: Boolean(s.requireDepositAlways) });
      const depValRaw = s.depositType === 'fixed' ? validation.piastersToEgp(s.depositValue || 0) : (s.depositValue ?? 50);

      const loyEnabledCheck = el('input', { type: 'checkbox', name: 'loyaltyEnabled', checked: Boolean(s.loyaltyEnabled) });
      const loyRewardSel = el('select', { name: 'loyaltyRewardType' },
        el('option', { value: 'free_cheapest_service' }, 'أرخص خدمة مجاناً'),
        el('option', { value: 'percent_off' }, 'نسبة خصم (%)'),
        el('option', { value: 'fixed_off' }, 'خصم ثابت (ج.م)'));
      loyRewardSel.value = s.loyaltyRewardType || 'free_cheapest_service';
      const loyValRaw = s.loyaltyRewardType === 'fixed_off'
        ? validation.piastersToEgp(s.loyaltyRewardValue || 0)
        : (s.loyaltyRewardValue ?? 0);

      const form = el('form', { class: 'editor', noValidate: true },
        inputField('اسم الصالون', { type: 'text', name: 'name', value: s.name }, 'grow'),
        inputField('وصف مختصر', { type: 'text', name: 'about', value: s.about }, 'grow'),
        inputField('العنوان', { type: 'text', name: 'address', value: s.address }, 'grow'),
        inputField('موبايل الصالون', { type: 'tel', name: 'phone', value: s.phone || '', dir: 'ltr' }),
        el('div', { class: 'field' }, el('label', {}, 'تقسيم المواعيد', stepSel)),
        inputField('أقصى حجز مسبق (أيام)', { type: 'number', name: 'maxDaysAhead', value: String(s.maxDaysAhead || 14), min: '1', max: '60' }),
        inputField('أقصى حجوزات مفتوحة لنفس الرقم', { type: 'number', name: 'maxOpenBookingsPerPhone', value: String(s.maxOpenBookingsPerPhone || 2), min: '1', max: '10' }),
        inputField('وقت فاصل بين العملاء (دقائق)', { type: 'number', name: 'bufferMin', value: String(s.bufferMin || 0), min: '0', max: '60' }),
        inputField('حد الإلغاء/التعديل قبل الموعد (دقيقة)', { type: 'number', name: 'cancelCutoffMin', value: String(s.cancelCutoffMin ?? 60), min: '0', max: '1440' }),
        inputField('سياسة الإلغاء', { type: 'text', name: 'cancellationPolicy', value: s.cancellationPolicy || '' }, 'grow'),
        inputField('طلب عربون بعد عدد غياب', { type: 'number', name: 'noShowDepositThreshold', value: String(s.noShowDepositThreshold ?? 2), min: '0', max: '20' }),
        el('label', { class: 'check' }, depAlwaysCheck, 'عربون إجباري لكل العملاء'),
        el('div', { class: 'field' }, el('label', {}, 'نوع العربون', depTypeSel)),
        inputField('قيمة العربون (% أو ج.م)', { type: 'number', name: 'depositValue', value: String(depValRaw), min: '0', step: '1' }),
        inputField('رقم فودافون كاش', { type: 'tel', name: 'vodafoneCashNumber', value: s.vodafoneCashNumber || '', dir: 'ltr' }),
        inputField('حساب InstaPay', { type: 'text', name: 'instapayHandle', value: s.instapayHandle || '', dir: 'ltr' }),
        el('label', { class: 'check' }, loyEnabledCheck, 'تفعيل برنامج الولاء (نقاط الزيارات)'),
        inputField('عدد الزيارات للمكافأة', { type: 'number', name: 'loyaltyTargetVisits', value: String(s.loyaltyTargetVisits || 10), min: '2', max: '50' }),
        el('div', { class: 'field' }, el('label', {}, 'نوع مكافأة الولاء', loyRewardSel)),
        inputField('قيمة المكافأة (% أو ج.م)', { type: 'number', name: 'loyaltyRewardValue', value: String(loyValRaw), min: '0', step: '1' }),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'احفظ الإعدادات'),
        err);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        err.textContent = '';
        const c = form.elements;
        const dType = c.depositType.value;
        const dVal = dType === 'fixed' ? validation.egpToPiasters(c.depositValue.value) : Number(c.depositValue.value);
        const lType = c.loyaltyRewardType.value;
        const lVal = lType === 'fixed_off'
          ? validation.egpToPiasters(c.loyaltyRewardValue.value || '0')
          : (lType === 'percent_off' ? Number(c.loyaltyRewardValue.value || '0') : 0);
        const res = await api.put('/api/admin/settings', {
          name: c.name.value,
          about: c.about.value,
          address: c.address.value,
          phone: c.phone.value,
          slotStep: Number(c.slotStep.value),
          maxDaysAhead: Number(c.maxDaysAhead.value),
          maxOpenBookingsPerPhone: Number(c.maxOpenBookingsPerPhone.value),
          bufferMin: Number(c.bufferMin.value),
          cancelCutoffMin: Number(c.cancelCutoffMin.value),
          cancellationPolicy: c.cancellationPolicy.value,
          noShowDepositThreshold: Number(c.noShowDepositThreshold.value),
          requireDepositAlways: depAlwaysCheck.checked,
          depositType: dType,
          depositValue: dVal,
          vodafoneCashNumber: c.vodafoneCashNumber.value,
          instapayHandle: c.instapayHandle.value,
          loyaltyEnabled: loyEnabledCheck.checked,
          loyaltyTargetVisits: Number(c.loyaltyTargetVisits.value || 10),
          loyaltyRewardType: lType,
          loyaltyRewardValue: lVal,
        });
        if (!res.ok) {
          err.textContent = res.message;
          return;
        }
        await loadAdminState();
        $('#team-saved').textContent = 'تم حفظ إعدادات الصالون.';
      });

      $('#salon-settings-box').replaceChildren(form);
    }

    function renderUsers() {
      const pendingBarbers = db.users.filter((u) => u.role === 'barber' && u.approvalStatus === 'pending');
      const roleLabels = { admin: 'مدير', cashier: 'كاشير', barber: 'حلاق', customer: 'عميل' };

      const pendingBox = pendingBarbers.map((u) => {
        const err = el('p', { class: 'error', role: 'alert' });
        const linkSel = el('select', {},
          el('option', { value: '' }, `إنشاء حلاق جديد (${u.displayName})`),
          ...db.barbers.map((b) => el('option', { value: String(b.id) }, `ربط بالحلاق: ${b.name}`)));
        return el('div', { class: 'editor' },
          el('div', { class: 'day-name' }, `${u.displayName} (@${u.username})${u.pendingSpecialty ? ` — ${u.pendingSpecialty}` : ''}`),
          el('div', { class: 'field' }, el('label', {}, 'الربط', linkSel)),
          el('button', {
            type: 'button',
            class: 'btn btn-small',
            onclick: async () => {
              err.textContent = '';
              const res = await api.post(`/api/admin/barbers/${u.id}/review`, {
                approve: true,
                barberId: linkSel.value ? Number(linkSel.value) : null,
              });
              if (!res.ok) { err.textContent = res.message; return; }
              await loadAdminState();
              $('#team-saved').textContent = `تمت الموافقة على حساب ${u.displayName}.`;
            },
          }, 'قبول'),
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-small',
            onclick: async () => {
              err.textContent = '';
              const res = await api.post(`/api/admin/barbers/${u.id}/review`, { approve: false });
              if (!res.ok) { err.textContent = res.message; return; }
              await loadAdminState();
            },
          }, 'رفض'),
          err);
      });

      const makeStaffForm = (u) => {
        const err = el('p', { class: 'error', role: 'alert' });
        const roleSel = el('select', { name: 'role' },
          el('option', { value: 'barber' }, 'حلاق'),
          el('option', { value: 'cashier' }, 'كاشير / استقبال'),
          el('option', { value: 'admin' }, 'صاحب الصالون'));
        roleSel.value = u?.role || 'barber';

        const barberSel = el('select', { name: 'barberId' },
          el('option', { value: '' }, 'بدون ربط بملف حلاق'),
          ...db.barbers.map((b) => el('option', { value: String(b.id) }, b.name)));
        barberSel.value = u?.barberId ? String(u.barberId) : '';

        const activeCheck = el('input', { type: 'checkbox', checked: u ? u.isActive : true });
        const barberWrap = el('div', { class: 'field' }, el('label', {}, 'مرتبط بالحلاق', barberSel));
        barberWrap.hidden = roleSel.value === 'cashier';
        roleSel.addEventListener('change', () => { barberWrap.hidden = roleSel.value === 'cashier'; });

        const resetInput = u && el('input', { type: 'password', dir: 'ltr', placeholder: 'باسورد مؤقت جديد' });

        const f = el('form', { class: 'editor', noValidate: true },
          u && el('div', { class: 'day-name' },
            `${u.displayName} (${roleLabels[u.role] || u.role})`,
            !u.isActive && el('span', { class: 'status status-cancelled', style: 'margin-inline-start:6px' }, `موقوف${u.disabledReason ? `: ${u.disabledReason}` : ''}`)),
          inputField('اسم العرض', { type: 'text', name: 'displayName', value: u?.displayName || '' }),
          inputField('اسم المستخدم', { type: 'text', name: 'username', value: u?.username || '', dir: 'ltr' }),
          el('div', { class: 'field' }, el('label', {}, 'الصلاحية', roleSel)),
          barberWrap,
          !u && inputField('كلمة المرور', { type: 'password', name: 'password', value: '', dir: 'ltr' }),
          u && el('label', { class: 'check' }, activeCheck, 'مفعّل'),
          el('button', { type: 'submit', class: `btn btn-small${u ? ' btn-outline' : ''}` }, u ? 'حفظ التعديل' : 'إضافة حساب'),
          u && el('div', { class: 'field' }, el('label', {}, 'Reset كلمة المرور', resetInput)),
          u && el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => {
              err.textContent = '';
              const res = await api.post(`/api/admin/users/${u.id}/reset-password`, { newPassword: resetInput.value });
              if (!res.ok) { err.textContent = res.message; return; }
              resetInput.value = '';
              await loadAdminState();
              $('#team-saved').textContent = `تم إعادة تعيين كلمة مرور ${u.displayName} (سيُطلب تغييرها عند الدخول).`;
            },
          }, 'تصفير الباسورد'),
          u && el('button', {
            type: 'button',
            class: `btn btn-small ${u.isActive ? 'btn-danger' : 'btn-outline'}`,
            onclick: async () => {
              err.textContent = '';
              const reason = u.isActive ? (prompt('سبب إيقاف الحساب (اختياري):') || '') : '';
              const res = await api.post(`/api/admin/users/${u.id}/status`, { isActive: !u.isActive, reason });
              if (!res.ok) { err.textContent = res.message; return; }
              await loadAdminState();
            },
          }, u.isActive ? 'إيقاف الحساب' : 'إعادة التفعيل'),
          err);

        f.addEventListener('submit', async (event) => {
          event.preventDefault();
          err.textContent = '';
          const c = f.elements;
          const res = await api.post('/api/admin/users', {
            id: u?.id ?? null,
            displayName: c.displayName.value,
            username: c.username.value,
            role: roleSel.value,
            barberId: roleSel.value !== 'cashier' && barberSel.value ? Number(barberSel.value) : null,
            password: c.password ? c.password.value : '',
            isActive: u ? activeCheck.checked : true,
          });
          if (!res.ok) {
            err.textContent = res.message;
            return;
          }
          await loadAdminState();
          $('#team-saved').textContent = 'تم حفظ الحساب.';
        });
        return f;
      };

      const staffUsers = db.users.filter((u) => u.role !== 'customer' && u.approvalStatus !== 'pending');
      const customerUsers = db.users.filter((u) => u.role === 'customer');

      const customerRows = customerUsers.map((u) => {
        const err = el('p', { class: 'error', role: 'alert' });
        const resetInput = el('input', { type: 'password', dir: 'ltr', placeholder: 'باسورد مؤقت' });
        return el('div', { class: 'editor' },
          el('div', { class: 'day-name' }, `${u.displayName} • ${u.phone || u.username}`),
          el('div', { class: 'field' }, el('label', {}, 'Reset كلمة المرور', resetInput)),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => {
              err.textContent = '';
              const res = await api.post(`/api/admin/users/${u.id}/reset-password`, { newPassword: resetInput.value });
              if (!res.ok) { err.textContent = res.message; return; }
              resetInput.value = '';
              await loadAdminState();
              $('#team-saved').textContent = `تم إعادة تعيين كلمة مرور ${u.displayName}.`;
            },
          }, 'تصفير الباسورد'),
          el('button', {
            type: 'button',
            class: `btn btn-small ${u.isActive ? 'btn-danger' : 'btn-outline'}`,
            onclick: async () => {
              err.textContent = '';
              const res = await api.post(`/api/admin/users/${u.id}/status`, { isActive: !u.isActive, reason: '' });
              if (!res.ok) { err.textContent = res.message; return; }
              await loadAdminState();
            },
          }, u.isActive ? 'إيقاف' : 'تفعيل'),
          err);
      });

      $('#users-list').replaceChildren(
        ...(pendingBox.length ? [el('h3', {}, 'طلبات انضمام حلاقين (مستني موافقة)'), ...pendingBox] : []),
        el('h3', { style: 'margin-top:var(--space-3)' }, 'حسابات الفريق'),
        ...staffUsers.map(makeStaffForm),
        el('h3', { style: 'margin-top:var(--space-3)' }, 'إضافة حساب فريق جديد'),
        makeStaffForm(null),
        ...(customerRows.length ? [el('h3', { style: 'margin-top:var(--space-3)' }, 'حسابات العملاء المسجلين'), ...customerRows] : []),
      );
    }

    function renderPhotosAndReviews() {
      const photosBox = $('#photos-review-list');
      const revBox = $('#reviews-moderation-list');
      if (photosBox) {
        const photos = [...(db.barberPhotos || [])].sort((a, b) => (a.status === 'pending' ? -1 : 1) || b.id - a.id);
        const statusMeta = {
          pending: ['status-confirmed', 'مستني موافقة'],
          approved: ['status-done', 'مقبول'],
          rejected: ['status-cancelled', 'مرفوض'],
        };
        const cards = photos.map((p) => {
          const [cls, txt] = statusMeta[p.status] || ['status-neutral', p.status];
          const noteIn = el('input', { type: 'text', placeholder: 'ملاحظة (اختياري)', value: p.reviewNote || '', maxLength: 120 });
          return el('div', { class: 'gallery-card' },
            el('img', { src: p.photoPath, alt: p.caption || barberName(p.barberId) }),
            el('div', { class: 'gallery-meta' },
              el('strong', {}, barberName(p.barberId)),
              el('span', { class: `status ${cls}` }, txt),
              p.caption && el('span', {}, p.caption),
              noteIn,
              el('div', { class: 'inline-actions', style: 'margin-bottom:0' },
                p.status !== 'approved' && el('button', {
                  type: 'button',
                  class: 'btn btn-small',
                  onclick: async () => {
                    await api.post(`/api/admin/barber-photos/${p.id}/review`, { status: 'approved', reviewNote: noteIn.value });
                    await loadAdminState();
                  },
                }, 'موافقة'),
                p.status !== 'rejected' && el('button', {
                  type: 'button',
                  class: 'btn btn-danger btn-small',
                  onclick: async () => {
                    await api.post(`/api/admin/barber-photos/${p.id}/review`, { status: 'rejected', reviewNote: noteIn.value });
                    await loadAdminState();
                  },
                }, 'رفض'),
                el('button', {
                  type: 'button',
                  class: 'btn btn-outline btn-small',
                  onclick: async () => {
                    await api.del(`/api/barber/photos/${p.id}`);
                    await loadAdminState();
                  },
                }, 'حذف'))));
        });
        photosBox.replaceChildren(
          el('div', { class: 'gallery-grid' }, ...(cards.length ? cards : [el('p', { class: 'empty' }, 'مفيش صور مرفوعة من الحلاقين لسه.')])),
        );
      }

      if (revBox) {
        const revs = [...(db.reviews || [])].sort((a, b) => b.id - a.id);
        const rows = revs.map((r) =>
          el('li', { class: `row${r.isVisible === false ? ' is-cancelled' : ''}` },
            el('div', { class: 'row-time' }, `★ ${r.rating}/5`, el('small', {}, barberName(r.barberId))),
            el('div', { class: 'row-info' },
              el('p', {}, el('strong', {}, r.customerName || 'عميل'), ' ', r.isVisible === false && el('span', { class: 'status status-cancelled' }, 'مخفي')),
              r.comment && el('p', { class: 'meta' }, r.comment)),
            el('div', { class: 'row-action' },
              el('button', {
                type: 'button',
                class: `btn btn-small ${r.isVisible === false ? 'btn-outline' : 'btn-danger'}`,
                onclick: async () => {
                  await api.post(`/api/admin/reviews/${r.id}/visibility`, { isVisible: r.isVisible === false });
                  await loadAdminState();
                },
              }, r.isVisible === false ? 'إظهار' : 'إخفاء'))));
        revBox.replaceChildren(
          el('h3', { style: 'margin-top:var(--space-3)' }, 'تقييمات العملاء'),
          el('ul', { class: 'rows' }, ...(rows.length ? rows : [el('li', { class: 'empty' }, 'مفيش تقييمات لسه.')])),
        );
      }
    }

    function renderOverview() {
      const box = $('#admin-overview');
      if (!box || !db) return;
      const ov = db.overview || {};
      const lowLabel = ov.lowStockCount > 0
        ? `${ov.lowStockCount} صنف (${(ov.lowStockProducts || []).map((p) => p.name).slice(0, 2).join('، ')})`
        : 'مفيش نواقص';
      box.replaceChildren(
        el('div', { class: 'stat-card' }, el('span', {}, 'دخل النهارده'), el('strong', {}, money(ov.todayIncomePiasters || 0))),
        el('div', { class: 'stat-card' }, el('span', {}, 'حجوزات اليوم'), el('strong', {}, String(ov.todayBookedCount || 0))),
        el('div', { class: 'stat-card' }, el('span', {}, 'الطابور النشط'), el('strong', {}, String(ov.queueActiveCount || 0))),
        el('div', { class: 'stat-card' }, el('span', {}, 'غياب النهارده'), el('strong', { style: ov.todayNoShowCount ? 'color:var(--red)' : '' }, String(ov.todayNoShowCount || 0))),
        el('div', { class: 'stat-card' }, el('span', {}, 'نواقص المخزن'), el('strong', { style: ov.lowStockCount ? 'color:var(--red); font-size:1rem' : 'font-size:1rem' }, lowLabel)),
      );
    }

    function renderBackupsBox() {
      const box = $('#backup-box');
      if (!box || !db) return;
      const statusMsg = el('p', { class: 'saved', role: 'status' });
      const errMsg = el('p', { class: 'error', role: 'alert' });
      const createBtn = el('button', { type: 'button', class: 'btn btn-small' }, 'إنشاء نسخة احتياطية الآن');
      createBtn.addEventListener('click', async () => {
        createBtn.disabled = true;
        errMsg.textContent = '';
        statusMsg.textContent = '';
        const res = await api.post('/api/admin/backups');
        createBtn.disabled = false;
        if (!res.ok) { errMsg.textContent = res.message; return; }
        statusMsg.textContent = `تم حفظ النسخة: ${res.backup.filename}`;
        await loadAdminState();
      });

      const restoreFile = el('input', { type: 'file', accept: '.zip,application/zip' });
      const restoreSubmit = el('button', { type: 'submit', class: 'btn btn-danger btn-small' }, 'استرجاع من ملف .zip');
      const restoreForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' }, el('label', {}, 'استرجاع قاعدة البيانات والصور من نسخة احتياطية (.zip)', restoreFile)),
        restoreSubmit);
      restoreForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        errMsg.textContent = '';
        statusMsg.textContent = '';
        const file = restoreFile.files?.[0];
        if (!file) { errMsg.textContent = 'اختار ملف .zip الأول.'; return; }
        if (!confirm('سيتم استبدال قاعدة البيانات والصور الحالية بالنسخة المختارة. متأكد؟')) return;
        restoreSubmit.disabled = true;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          }
          const res = await api.post('/api/admin/backups/restore', { archiveBase64: btoa(binary) });
          if (!res.ok) { errMsg.textContent = res.message; return; }
          statusMsg.textContent = 'تم استرجاع النسخة الاحتياطية بنجاح.';
          await loadAdminState();
        } catch {
          errMsg.textContent = 'تعذر قراءة ملف النسخة الاحتياطية.';
        } finally {
          restoreSubmit.disabled = false;
        }
      });

      const rows = (db.backups || []).map((b) =>
        el('li', { class: 'row' },
          el('div', { class: 'row-time' }, `${Math.max(1, Math.round(b.sizeBytes / 1024))} KB`),
          el('div', { class: 'row-info' },
            el('p', { dir: 'ltr', style: 'text-align:start' }, el('strong', {}, b.filename)),
            el('p', { class: 'meta' }, b.createdAt.slice(0, 16).replace('T', ' '))),
          el('div', { class: 'row-action', style: 'flex-wrap:wrap' },
            el('a', { class: 'btn btn-outline btn-small', href: `/api/admin/backups/download?file=${encodeURIComponent(b.filename)}` }, 'تحميل'),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: async () => {
                if (!confirm(`استرجاع النسخة ${b.filename}؟`)) return;
                const r = await api.post('/api/admin/backups/restore', { filename: b.filename });
                if (!r.ok) { errMsg.textContent = r.message; return; }
                statusMsg.textContent = `تم استرجاع ${b.filename}.`;
                await loadAdminState();
              },
            }, 'استرجاع'))));

      box.replaceChildren(
        el('div', { class: 'inline-actions' },
          createBtn,
          el('a', { class: 'btn btn-outline btn-small', href: '/api/admin/backups/download' }, 'تحميل نسخة فورية (.zip)')),
        el('p', { class: 'hint', style: 'text-align:start; margin-bottom:var(--space-2)' }, 'النظام ياخد نسخة يومية تلقائياً لـ الداتابيز + الصور (ويحتفظ بآخر 14 نسخة يومية).'),
        restoreForm,
        errMsg,
        statusMsg,
        el('ul', { class: 'rows' }, ...(rows.length ? rows : [el('li', { class: 'empty' }, 'مفيش نسخ محفوظة في مجلد backups لسه.')])),
      );
    }

    async function loadAdminState({ fromSync = false } = {}) {
      if (!currentUser || currentUser.role !== 'admin') return;
      const res = await api.get('/api/admin/state');
      if (!res.ok) {
        if (res.error === 'AUTH_REQUIRED' || res.error === 'FORBIDDEN') {
          currentUser = null;
          renderView();
        }
        return;
      }
      db = res.data;
      if (!$('#date').value) {
        const bDate = booking.currentBusinessDate(db, new Date());
        $('#date').value = bDate;
        $('#off-date').min = bDate;
      }
      $('#admin-user-bar').replaceChildren(
        el('div', { class: 'user-bar-info' },
          el('strong', {}, currentUser.displayName),
          el('span', { class: 'status status-confirmed' }, 'صاحب الصالون')),
        el('div', { class: 'user-bar-actions' },
          el('a', { class: 'btn btn-outline btn-small', href: '/?page=barber' }, 'شاشة الحلاق'),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => {
              await api.post('/api/auth/logout');
              currentUser = null;
              db = null;
              renderView();
            },
          }, 'تسجيل الخروج')),
      );
      if (fromSync) {
        const active = document.activeElement;
        const editingForm = active && active.closest('form') && appBox.contains(active);
        if (editingForm) return;
      }
      renderVisibleTab();
    }

    function renderView() {
      if (!currentUser) {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(renderLoginCard({
          title: 'دخول صاحب الصالون',
          subtitle: 'لوحة التحكم الكاملة في الحجوزات والكاشير والمخزن والتقارير.',
          onSuccess: async (user) => {
            currentUser = user;
            renderView();
          },
        }));
        return;
      }

      if (currentUser.role !== 'admin') {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(
          el('div', { class: 'sheet login-sheet' },
            el('h2', {}, 'دخول غير مصرح'),
            el('p', { class: 'hint' }, `أنت مسجل حالياً بحساب (${currentUser.displayName}).`),
            el('div', { class: 'actions' },
              currentUser.role === 'barber' && el('a', { class: 'btn btn-outline', href: '/?page=barber' }, 'لوحة الحلاق'),
              el('button', {
                type: 'button',
                class: 'btn btn-danger',
                onclick: async () => {
                  await api.post('/api/auth/logout');
                  currentUser = null;
                  renderView();
                },
              }, 'تسجيل الخروج'))),
        );
        return;
      }

      if (currentUser.mustChangePassword) {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(
          el('div', { class: 'sheet' },
            el('h2', {}, 'تغيير كلمة المرور المؤقتة'),
            el('p', { class: 'notice notice-warn' }, 'لازم تغير كلمة المرور المؤقتة الأول.'),
            renderPasswordForm(async () => {
              const me = await api.get('/api/auth/me');
              if (me.ok) currentUser = me.user;
              renderView();
            })),
        );
        return;
      }

      authBox.hidden = true;
      appBox.hidden = false;
      $('#admin-password-box').replaceChildren(renderPasswordForm(loadAdminState));
      loadAdminState();
    }

    $('#off-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const dayOff = {
        date: $('#off-date').value,
        barberId: $('#off-barber').value ? Number($('#off-barber').value) : null,
        reason: $('#off-reason').value,
      };
      const result = await api.post('/api/admin/days-off', dayOff);
      $('#off-error').textContent = result.ok ? '' : result.message;
      const affectedCount = result.affected?.length || 0;
      const affectedNote = affectedCount ? ` (تنبيه: فيه ${affectedCount} حجوزات مؤكدة متأثرة)` : '';
      $('#off-saved').textContent = result.ok ? `اتضافت إجازة ${longDate(dayOff.date)}${affectedNote}.` : '';
      if (result.ok) {
        $('#off-form').reset();
        await loadAdminState();
      }
    });

    $('#hours-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const week = [...$('#hours-list').children].map((rowEl) => {
        const [open, close] = [...rowEl.querySelectorAll('select')].map((s) => Number(s.value));
        return { open, close, isClosed: rowEl.querySelector('input').checked };
      });
      const result = await api.put('/api/admin/hours', { week });
      $('#hours-error').textContent = result.ok ? '' : result.message;
      $('#team-saved').textContent = result.ok ? 'اتحفظت مواعيد العمل. الحجوزات القديمة زي ما هي.' : '';
      if (result.ok) await loadAdminState();
    });

    const todayKey = time.toDateKey(new Date());
    $('#date').value = todayKey;
    $('#off-date').min = todayKey;
    $('#date').addEventListener('change', () => db && renderBookings());
    $('#barber').addEventListener('change', () => db && renderBookings());
    $('#prev').addEventListener('click', () => {
      $('#date').value = time.addDays($('#date').value || todayKey, -1);
      if (db) renderBookings();
    });
    $('#next-day').addEventListener('click', () => {
      $('#date').value = time.addDays($('#date').value || todayKey, 1);
      if (db) renderBookings();
    });
    $('#today').addEventListener('click', () => {
      $('#date').value = db ? booking.currentBusinessDate(db, new Date()) : time.toDateKey(new Date());
      if (db) renderBookings();
    });

    const me = await api.get('/api/auth/me');
    if (me.ok) {
      if (!me.setupCompleted) {
        location.replace('/?page=setup');
        return;
      }
      currentUser = me.user;
    }
    renderView();
    api.subscribe(() => {
      if (currentUser?.role === 'admin') loadAdminState({ fromSync: true });
    });
  };
})(globalThis.Salon);
