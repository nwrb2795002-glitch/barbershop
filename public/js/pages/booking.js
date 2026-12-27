(function (Salon) {
  Salon.pages.booking = async () => {
    const { $, el, money, longDate, definitionList, applySalonBranding, renderErrorState, saveRecent } = Salon.ui;
    const { time, booking, validation, api } = Salon;
    const DRAFT_KEY = 'salon-draft';
    const STEPS = ['الخدمات', 'الحلاق', 'اليوم', 'الساعة', 'بياناتك', 'التأكيد'];

    const initial = await api.get('/api/public');
    if (!initial.ok) {
      renderErrorState(initial.message);
      return;
    }
    if (!initial.setupCompleted || !initial.data) {
      location.replace('/?page=setup');
      return;
    }

    let db = initial.data;
    applySalonBranding(db.salon);

    const meRes = await api.get('/api/auth/me');
    const currentUser = meRes.ok ? meRes.user : null;

    let step = 0;
    let draft = readDraft();
    let pendingMessage = '';

    function readDraft() {
      let saved = {};
      try { saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY)) || {}; } catch {}
      if (saved.serviceId && (!Array.isArray(saved.serviceIds) || !saved.serviceIds.length)) {
        saved.serviceIds = [Number(saved.serviceId)];
      }
      const params = new URLSearchParams(location.search);
      const fromUrl = Number(params.get('service'));
      if (fromUrl) saved.serviceIds = [fromUrl];
      const fromServices = params.get('services');
      if (fromServices) {
        saved.serviceIds = fromServices.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
      }
      const fromBarber = params.get('barber');
      if (fromBarber === booking.ANY_BARBER) saved.barberId = booking.ANY_BARBER;
      else if (Number(fromBarber)) saved.barberId = Number(fromBarber);
      if (!Array.isArray(saved.serviceIds)) saved.serviceIds = [];
      return saved;
    }

    if (currentUser?.role === 'customer') {
      if (!draft.name) draft.name = currentUser.displayName;
      if (!draft.phone && currentUser.phone) draft.phone = currentUser.phone;
      if (!draft.barberId && currentUser.favoriteBarberId) draft.barberId = currentUser.favoriteBarberId;
    }

    const saveDraft = () => {
      try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch {}
    };

    const selectedServiceIds = () => booking.normalizeServiceIds({ serviceIds: draft.serviceIds });
    const resolvedFor = (barberId = draft.barberId) => booking.resolveServices(db, selectedServiceIds(), barberId);
    const barberObj = (id) => db.barbers.find((b) => b.id === id);
    const barberName = (id) => (id === booking.ANY_BARBER ? 'أي حلاق فاضي' : barberObj(id)?.name || '');
    const slotsFor = (date) => booking.availableSlots(db, { ...draft, serviceIds: selectedServiceIds(), date }, new Date());

    function choice(type, name, value, checked, disabled, ...content) {
      return el('label', { class: 'choice' },
        el('input', { type, name, value: String(value), checked, disabled }),
        el('span', {}, ...content));
    }

    const group = (title, className, items) =>
      el('fieldset', {},
        el('legend', {}, el('h2', { tabIndex: -1 }, title)),
        el('div', { class: `choices ${className}` }, items));

    function serviceStep() {
      const selected = new Set(selectedServiceIds());
      const summary = el('p', { class: 'hint', style: 'margin-top:var(--space-3)' });

      const updateSummary = () => {
        const ids = [...$('#step').querySelectorAll('input[name="serviceId"]:checked')].map((i) => Number(i.value));
        const res = booking.resolveServices(db, ids, null);
        summary.textContent = res.ok
          ? `المختار: ${res.items.length} ${res.items.length === 1 ? 'خدمة' : 'خدمات'} • المدة ${res.totalDuration} دقيقة • الإجمالي ${money(res.totalPricePiasters)}`
          : 'اختار خدمة واحدة أو أكتر.';
      };

      const view = group('عايز تعمل إيه؟ (تقدر تختار أكتر من خدمة)', '', db.services.filter((s) => s.isActive).map((s) =>
        choice('checkbox', 'serviceId', s.id, selected.has(s.id), false,
          el('span', {}, s.name, el('small', {}, `${s.durationMin} دقيقة`)),
          el('b', {}, money(s.pricePiasters)))));
      view.addEventListener('change', updateSummary);
      view.append(summary);
      setTimeout(updateSummary, 0);
      return view;
    }

    function barberStep() {
      const ids = selectedServiceIds();
      const ratings = db.barberRatings || {};
      return group('مع مين؟', '', [booking.ANY_BARBER, ...db.barbers.filter((b) => b.isActive).map((b) => b.id)].map((id) => {
        const b = barberObj(id);
        const res = booking.resolveServices(db, ids, id);
        if (id !== booking.ANY_BARBER && !res.ok) return null;
        const priceTag = res.ok ? `${money(res.totalPricePiasters)} (${res.totalDuration} د)` : '';
        const r = id !== booking.ANY_BARBER ? ratings[id] : null;
        const ratingTag = r ? `★ ${r.average} (${r.count})` : '';
        const sub = id === booking.ANY_BARBER ? 'مواعيد أكتر' : [b?.specialty, ratingTag, priceTag].filter(Boolean).join(' • ');
        return choice('radio', 'barberId', id, draft.barberId === id, false,
          el('i', { class: 'avatar', 'aria-hidden': 'true' }, id === booking.ANY_BARBER ? '✦' : barberName(id)[0]),
          el('span', {}, barberName(id), sub && el('small', {}, sub)));
      }).filter(Boolean));
    }

    function waitlistBox(fullDates) {
      if (!fullDates.length) return null;
      const wDate = el('select', {}, fullDates.map((d) => el('option', { value: d }, longDate(d))));
      const wName = el('input', { type: 'text', value: draft.name || '', maxLength: 60 });
      const wPhone = el('input', { type: 'tel', dir: 'ltr', value: draft.phone || '' });
      const wPeriod = el('select', {},
        el('option', { value: 'any' }, 'أي وقت فاضي'),
        el('option', { value: 'morning' }, 'فترة بدري / الظهر'),
        el('option', { value: 'evening' }, 'بالليل'));
      const wErr = el('p', { class: 'error', role: 'alert' });
      const wSaved = el('p', { class: 'saved', role: 'status' });

      const form = el('form', { class: 'editor', noValidate: true, style: 'margin-top:var(--space-3)' },
        el('div', { class: 'day-name' }, 'انضم لقائمة الانتظار لو حد لغى'),
        el('div', { class: 'field' }, el('label', {}, 'اليوم', wDate)),
        el('div', { class: 'field' }, el('label', {}, 'الفترة المفضلة', wPeriod)),
        el('div', { class: 'field' }, el('label', {}, 'الاسم', wName)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل', wPhone)),
        el('button', { type: 'button', class: 'btn btn-outline btn-small', onclick: async () => {
          wErr.textContent = '';
          wSaved.textContent = '';
          const res = await api.post('/api/waitlist', {
            name: wName.value,
            phone: wPhone.value,
            barberId: draft.barberId,
            date: wDate.value,
            serviceIds: selectedServiceIds(),
            preferredPeriod: wPeriod.value,
          });
          if (!res.ok) { wErr.textContent = res.message; return; }
          wSaved.textContent = 'اتسجلت في قائمة الانتظار! هنكلمك فوراً لو ميعاد اتفتح.';
        } }, 'سجل في قائمة الانتظار'),
        wErr,
        wSaved);

      return form;
    }

    function dayStep() {
      const now = new Date();
      const today = time.toDateKey(now);
      const startDate = booking.currentBusinessDate(db, now);
      const endDate = time.addDays(today, booking.maxDaysOf(db));
      const days = [];
      for (let d = startDate; d <= endDate; d = time.addDays(d, 1)) days.push(d);

      let available = 0;
      const fullDates = [];
      const items = days.map((date) => {
        const off = booking.checkDate(db, date, now) === 'DAY_OFF' ||
          (draft.barberId !== booking.ANY_BARBER && (booking.isDayOff(db, date, draft.barberId) || !booking.hoursFor(db, date, draft.barberId)));
        const full = !off && slotsFor(date).length === 0;
        if (full) fullDates.push(date);
        if (!off && !full) available += 1;
        const d = time.fromDateKey(date);
        const dayTitle = date === startDate && startDate !== today
          ? 'سهرة اليوم'
          : (date === today ? 'النهارده' : time.dayName(date));
        return choice('radio', 'date', date, draft.date === date && !off && !full, off || full,
          el('small', {}, dayTitle),
          el('strong', {}, String(d.getUTCDate())),
          el('small', {}, off ? 'إجازة' : full ? 'مليان' : d.toLocaleDateString('ar-EG', { timeZone: 'UTC', month: 'long' })));
      });
      const view = group('يوم إيه؟', 'days', items);
      if (!available) {
        view.append(el('p', { class: 'empty' }, 'مفيش مواعيد متاحة في الأيام الجاية. ارجع واختار حلاق أو خدمة تانية.'));
      }
      const wBox = waitlistBox(fullDates);
      if (wBox) view.append(wBox);
      return view;
    }

    const PERIODS = [
      ['الظهر', 0, 16 * 60],
      ['العصر', 16 * 60, 19 * 60],
      ['بالليل', 19 * 60, 24 * 60],
      ['بعد نص الليل', 24 * 60, 31 * 60],
    ];

    function timePicker(slots) {
      const resolved = resolvedFor();
      const totalDur = resolved.ok ? resolved.totalDuration : 30;
      const last = slots.length - 1;
      const range = el('input', {
        type: 'range',
        id: 'start',
        min: '0',
        max: String(last),
        step: '1',
        'aria-label': 'ساعة الحجز',
      });
      range.value = String(Math.max(0, slots.indexOf(draft.start)));
      const big = el('p', { class: 'big', 'aria-hidden': 'true' });
      const under = el('p', { class: 'under' });
      const pin = el('output', { class: 'pin', 'aria-hidden': 'true' });
      const chips = PERIODS.map(([label, from, to]) => {
        const first = slots.findIndex((s) => s >= from && s < to);
        return first !== -1 && el('button', { type: 'button', class: 'chip', onclick: () => move(first) }, label);
      });

      function update() {
        const index = Number(range.value);
        const start = slots[index];
        const at = last ? index / last : 1;
        const [clock, period] = time.format12(start).split(' ');
        range.dataset.start = String(start);
        range.style.setProperty('--fill', `calc(1.3rem + (100% - 2.6rem) * ${at})`);
        range.setAttribute('aria-valuetext', time.format12(start, { markOvernight: true }));
        big.replaceChildren(clock, el('small', {}, period));
        under.replaceChildren(
          start >= 1440 ? 'بعد نص الليل • هتخلص ' : 'هتخلص ',
          el('b', {}, time.format12(start + totalDur, { markOvernight: true })),
          ` (${totalDur} دقيقة)`,
        );
        pin.textContent = time.format12(start);
        pin.style.setProperty('--at', at);
        chips.forEach((chip, i) => {
          if (chip) chip.setAttribute('aria-pressed', String(start >= PERIODS[i][1] && start < PERIODS[i][2]));
        });
      }

      function move(index) {
        range.value = String(Math.min(last, Math.max(0, index)));
        update();
      }

      const nudge = (label, by) =>
        el('button', { type: 'button', class: 'chip', onclick: () => move(Number(range.value) + by) }, label);

      range.addEventListener('input', update);
      update();
      return el('div', { class: 'picker' }, big, under,
        el('div', { class: 'slider' }, pin, range,
          el('div', { class: 'ends' }, el('span', {}, time.format12(slots[0])), el('span', {}, time.format12(slots[last])))),
        el('div', { class: 'nudge' }, nudge('أبدر', -1), chips, nudge('أأخر', 1)));
    }

    function timeStep() {
      const slots = slotsFor(draft.date);
      const title = el('h2', { tabIndex: -1 }, `الساعة كام يوم ${longDate(draft.date)}؟`);
      const body = slots.length
        ? timePicker(slots)
        : el('p', { class: 'empty' }, 'المواعيد في اليوم ده خلصت. ارجع واختار يوم تاني.');
      return el('div', {}, title, body);
    }

    function field(id, label, value, props) {
      return el('div', { class: 'field' },
        el('label', { htmlFor: id }, label),
        el('input', { id, name: id, value: value || '', 'aria-describedby': 'error', ...props }));
    }

    const detailsStep = () =>
      el('div', {}, el('h2', { tabIndex: -1 }, 'بياناتك'),
        field('name', 'الاسم', draft.name, { type: 'text', autocomplete: 'name', maxLength: 60 }),
        field('phone', 'رقم الموبايل', draft.phone, { type: 'tel', inputMode: 'numeric', autocomplete: 'tel', dir: 'ltr' }),
        field('notes', 'ملاحظات للحلاق (اختياري)', draft.notes, { type: 'text', maxLength: 200 }));

    function reviewStep() {
      const resolved = resolvedFor();
      const rows = [
        ['الخدمات', resolved.ok ? resolved.items.map((i) => i.serviceName).join(' + ') : ''],
        ['الحلاق', barberName(draft.barberId)],
        ['اليوم', longDate(draft.date)],
        ['الساعة', time.format12(draft.start, { markOvernight: true })],
        ['المدة الإجمالية', `${resolved.ok ? resolved.totalDuration : 0} دقيقة`],
        ['السعر الإجمالي', money(resolved.ok ? resolved.totalPricePiasters : 0)],
        ['الاسم', draft.name],
        ['الموبايل', draft.phone],
      ];
      if (draft.notes) rows.push(['ملاحظات', draft.notes]);

      return el('div', {}, el('h2', { tabIndex: -1 }, 'راجع حجزك'),
        definitionList(rows),
        resolved.ok && resolved.totalPricePiasters > 0 && Salon.pay.box(resolved.totalPricePiasters),
        db.salon.cancellationPolicy && el('p', { class: 'hint' }, db.salon.cancellationPolicy));
    }

    const VIEWS = [serviceStep, barberStep, dayStep, timeStep, detailsStep, reviewStep];

    function firstMissing() {
      const ids = selectedServiceIds();
      const barberOk = draft.barberId === booking.ANY_BARBER || db.barbers.some((b) => b.id === draft.barberId && b.isActive);
      const servicesOk = ids.length > 0 && booking.resolveServices(db, ids, draft.barberId).ok;
      const dateOk = Boolean(draft.date) &&
        !booking.checkDate(db, draft.date, new Date()) &&
        (draft.barberId === booking.ANY_BARBER || !booking.isDayOff(db, draft.date, draft.barberId));
      const startOk = dateOk && Number.isInteger(draft.start) && slotsFor(draft.date).includes(draft.start);
      const detailsOk = validation.isValidName(draft.name || '') && validation.isValidPhone(draft.phone || '');
      const done = [servicesOk, barberOk, dateOk, startOk, detailsOk];
      const index = done.findIndex((ok) => !ok);
      return index === -1 ? STEPS.length - 1 : index;
    }

    async function render({ focus = true, message = '' } = {}) {
      step = Math.min(step, firstMissing());
      $('#progress').replaceChildren(...STEPS.map((name, i) =>
        el('li', { class: i < step ? 'done' : '', 'aria-current': i === step ? 'step' : null }, el('span', {}, name))));
      $('#step-label').textContent = `الخطوة ${step + 1} من ${STEPS.length}: ${STEPS[step]}`;
      $('#step').replaceChildren(VIEWS[step]());
      $('#error').textContent = message;
      $('#next').textContent = step === STEPS.length - 1 ? 'أكمل الطلب' : 'التالي';
      $('#back').hidden = step === 0;
      if (focus) $('#step h2').focus();
    }

    function goTo(target, options) {
      step = target;
      history.pushState({ step }, '');
      render(options);
    }

    const picked = (name) => $(`input[name="${name}"]:checked`)?.value;

    const READERS = [
      () => {
        const ids = [...$('#step').querySelectorAll('input[name="serviceId"]:checked')].map((i) => Number(i.value));
        if (!ids.length) return 'اختار خدمة واحدة على الأقل الأول.';
        if (JSON.stringify(ids) !== JSON.stringify(draft.serviceIds)) delete draft.start;
        draft.serviceIds = ids;
        draft.serviceId = ids[0];
      },
      () => {
        const value = picked('barberId');
        if (!value) return 'اختار حلاق الأول.';
        const id = value === booking.ANY_BARBER ? value : Number(value);
        if (id !== draft.barberId) delete draft.start;
        draft.barberId = id;
      },
      () => {
        const date = picked('date');
        if (!date) return 'اختار يوم الأول.';
        if (date !== draft.date) delete draft.start;
        draft.date = date;
      },
      () => {
        const start = $('#start')?.dataset.start;
        if (!start) return 'اختار ساعة الأول.';
        draft.start = Number(start);
      },
      () => {
        draft.name = validation.cleanName($('#name').value);
        draft.phone = validation.normalizePhone($('#phone').value);
        draft.notes = String($('#notes').value || '').trim().slice(0, 200);
        const nameOk = validation.isValidName(draft.name);
        const phoneOk = validation.isValidPhone(draft.phone);
        $('#name').setAttribute('aria-invalid', String(!nameOk));
        $('#phone').setAttribute('aria-invalid', String(!phoneOk));
        if (!nameOk) return validation.MESSAGES.NAME;
        if (!phoneOk) return validation.MESSAGES.PHONE;
      },
    ];

    async function refreshPublic() {
      const fresh = await api.get('/api/public');
      if (fresh.ok && fresh.data) db = fresh.data;
    }

    async function confirmBooking() {
      const payload = {
        ...draft,
        serviceIds: selectedServiceIds(),
        payMethod: Salon.pay.selected($('#step')),
      };

      const nextBtn = $('#next');
      nextBtn.disabled = true;
      const result = await Salon.pay.processing(() => api.post('/api/bookings', payload));
      nextBtn.disabled = false;

      if (!result.ok) {
        await refreshPublic();
        const slotProblem = ['TAKEN', 'PAST', 'OUT_OF_HOURS', 'DAY_OFF'].includes(result.error);
        if (!slotProblem) {
          await render({ message: result.message });
          return;
        }
        delete draft.start;
        saveDraft();
        if (step > 3) {
          pendingMessage = result.message;
          history.go(3 - step);
        } else {
          await render({ message: result.message });
        }
        return;
      }

      const { code, phone, customerName } = result.appointment;
      try {
        sessionStorage.setItem('salon-last', JSON.stringify({ code, phone }));
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {}
      saveRecent('salon-recent-bookings', { code, phone, customerName });
      location.replace('/?page=confirmation');
    }

    $('#form').addEventListener('submit', async (event) => {
      event.preventDefault();
      await refreshPublic();
      if (step === STEPS.length - 1) {
        await confirmBooking();
        return;
      }
      const message = READERS[step]();
      if (message) {
        $('#error').textContent = message;
        return;
      }
      saveDraft();
      goTo(step + 1);
    });

    $('#back').addEventListener('click', () => history.back());

    window.addEventListener('popstate', (event) => {
      step = event.state?.step ?? 0;
      render({ message: pendingMessage });
      pendingMessage = '';
    });

    step = selectedServiceIds().length ? 1 : 0;
    if (!new URLSearchParams(location.search).get('service') && !new URLSearchParams(location.search).get('services')) {
      step = firstMissing();
    }

    const startAt = Math.min(step, firstMissing());
    history.replaceState({ step: 0 }, '');
    for (let i = 1; i <= startAt; i += 1) history.pushState({ step: i }, '');
    await render({ focus: false });
  };
})(globalThis.Salon);
