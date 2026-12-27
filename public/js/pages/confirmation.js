(function (Salon) {
  Salon.pages.confirmation = async () => {
    const { $, el, money, summaryRows, definitionList, statusBadge, applySalonBranding, renderErrorState } = Salon.ui;
    const { api } = Salon;

    const pub = await api.get('/api/public');
    if (!pub.ok) {
      renderErrorState(pub.message);
      return;
    }
    if (!pub.setupCompleted || !pub.data) {
      location.replace('/?page=setup');
      return;
    }
    const db = pub.data;
    applySalonBranding(db.salon);

    function getLookupParams() {
      const url = new URLSearchParams(location.search);
      const qCode = url.get('code');
      const qPhone = url.get('phone');
      if (qCode && qPhone) return { code: qCode, phone: qPhone };
      try {
        return JSON.parse(sessionStorage.getItem('salon-last'));
      } catch {
        return null;
      }
    }

    async function copyCode(code, button) {
      try {
        await navigator.clipboard.writeText(code);
        button.textContent = 'اتنسخ رقم الحجز';
      } catch {
        button.textContent = 'انسخه بإيدك من فوق';
      }
    }

    function depositBox(appointment, params) {
      if (appointment.status !== 'pending_deposit' || appointment.depositRequiredPiasters <= 0) return null;
      const mSel = el('select', {},
        el('option', { value: 'vodafone_cash' }, 'فودافون كاش'),
        el('option', { value: 'instapay' }, 'InstaPay'));
      if (appointment.depositMethod) mSel.value = appointment.depositMethod;
      const refIn = el('input', { type: 'text', dir: 'ltr', value: appointment.depositReference || '', placeholder: 'رقم العملية أو رقم المحفظة' });
      const err = el('p', { class: 'error', role: 'alert' });
      const saved = el('p', { class: 'saved', role: 'status' });

      const form = el('form', { class: 'sheet', noValidate: true, style: 'margin-top:var(--space-3)' },
        el('h2', {}, `تأكيد تحويل العربون (${money(appointment.depositRequiredPiasters)})`),
        db.salon.vodafoneCashNumber && el('p', { class: 'hint' }, `فودافون كاش: `, el('strong', { dir: 'ltr' }, db.salon.vodafoneCashNumber)),
        db.salon.instapayHandle && el('p', { class: 'hint' }, `InstaPay: `, el('strong', { dir: 'ltr' }, db.salon.instapayHandle)),
        el('div', { class: 'field' }, el('label', {}, 'طريقة التحويل', mSel)),
        el('div', { class: 'field' }, el('label', {}, 'مرجع التحويل', refIn)),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'إرسال بيانات العربون للمراجعة'),
        err,
        saved);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        saved.textContent = '';
        const res = await api.post('/api/bookings/deposit', {
          code: params.code,
          phone: params.phone,
          depositMethod: mSel.value,
          depositReference: refIn.value,
        });
        if (!res.ok) { err.textContent = res.message; return; }
        saved.textContent = 'تم استلام بيانات العربون وهو مستني مراجعة وتأكيد الكاشير.';
      });
      return form;
    }

    function ticket(lookup, params) {
      const { appointment, review, canReview } = lookup;
      const copy = el('button', { type: 'button', class: 'btn', onclick: () => copyCode(appointment.code, copy) }, 'انسخ رقم الحجز');
      const rows = summaryRows(db, appointment);
      if (appointment.notes) rows.push(['ملاحظات', appointment.notes]);
      return [
        el('div', { class: 'sheet ticket' },
          el('i', { class: 'tick', 'aria-hidden': 'true' }, appointment.status === 'pending_deposit' ? '⏳' : '✓'),
          el('h1', {}, appointment.status === 'confirmed' ? 'حجزك اتأكد' : appointment.status === 'pending_deposit' ? 'الحجز مستني تأكيد العربون' : 'تفاصيل حجزك'),
          el('span', { class: 'under' }, 'رقم الحجز'),
          el('strong', { class: 'ticket-code' }, appointment.code),
          statusBadge(appointment.status),
          definitionList(rows)),
        depositBox(appointment, params),
        Salon.ui.renderReviewBox({
          existingReview: review || null,
          canReview: Boolean(canReview),
          payloadBase: { code: params.code, phone: params.phone },
          onSaved: () => location.reload(),
        }),
        el('p', { class: 'hint ticket-note no-print' }, 'احتفظ برقم الحجز، هتحتاجه لو حبيت تعدّل أو تلغي.'),
        el('div', { class: 'actions center' },
          copy,
          el('button', { type: 'button', class: 'btn btn-outline', onclick: () => print() }, 'اطبع'),
          el('a', { class: 'btn btn-outline', href: '/?page=my-bookings' }, 'حجوزاتي')),
      ].filter(Boolean);
    }

    const params = getLookupParams();
    let lookupResult = null;
    if (params?.code && params?.phone) {
      const lookup = await api.get(`/api/bookings/lookup?code=${encodeURIComponent(params.code)}&phone=${encodeURIComponent(params.phone)}`);
      if (lookup.ok) lookupResult = lookup;
    }

    $('#content').replaceChildren(...(lookupResult ? ticket(lookupResult, params) : [
      el('h1', {}, 'مفيش حجز جديد هنا'),
      el('p', {}, 'لو حجزت قبل كده، دوّر عليه برقم الحجز من صفحة حجوزاتي.'),
      el('div', { class: 'actions' },
        el('a', { class: 'btn', href: '/?page=booking' }, 'احجز'),
        el('a', { class: 'btn btn-outline', href: '/?page=my-bookings' }, 'حجوزاتي')),
    ]));
  };
})(globalThis.Salon);
