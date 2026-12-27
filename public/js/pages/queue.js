(function (Salon) {
  Salon.pages.queue = async () => {
    const { $, el, money, applySalonBranding, renderErrorState, saveRecent, loadRecent } = Salon.ui;
    const { time, booking, queue, api } = Salon;

    const root = $('#queue-root');
    const urlParams = new URLSearchParams(location.search);
    let activeTicketCode = urlParams.get('ticket') || '';
    if (!activeTicketCode) {
      const recent = loadRecent('salon-recent-queue', 'ticketCode');
      if (recent[0]?.ticketCode) activeTicketCode = recent[0].ticketCode;
    }

    let pubDb = null;
    let boardData = null;

    async function loadTicketDetails(code) {
      if (!code) return null;
      const res = await api.get(`/api/queue/ticket?code=${encodeURIComponent(code)}`);
      return res.ok ? res.ticket : null;
    }

    async function render() {
      const [pubRes, boardRes, meRes] = await Promise.all([
        api.get('/api/public'),
        api.get('/api/queue/board'),
        api.get('/api/auth/me'),
      ]);

      if (!pubRes.ok) {
        renderErrorState(pubRes.message);
        return;
      }
      if (!pubRes.setupCompleted || !pubRes.data) {
        location.replace('/?page=setup');
        return;
      }

      pubDb = pubRes.data;
      boardData = boardRes.ok ? boardRes : { businessDate: time.toDateKey(new Date()), barbers: [] };
      const currentUser = meRes.ok ? meRes.user : null;
      applySalonBranding(pubDb.salon);

      const ticket = activeTicketCode ? await loadTicketDetails(activeTicketCode) : null;

      const ticketReviewBox = ticket
        ? (() => {
            if (ticket.review) {
              return Salon.ui.renderReviewBox({ existingReview: ticket.review, canReview: false });
            }
            if (!ticket.canReview) return null;
            if (currentUser?.role === 'customer') {
              return Salon.ui.renderReviewBox({
                existingReview: null,
                canReview: true,
                payloadBase: { queueEntryId: ticket.id },
                onSaved: () => render(),
              });
            }
            const gPhone = el('input', { type: 'tel', dir: 'ltr', placeholder: '01xxxxxxxxx' });
            const gRating = el('select', {},
              el('option', { value: '5' }, '★★★★★ (5)'),
              el('option', { value: '4' }, '★★★★☆ (4)'),
              el('option', { value: '3' }, '★★★☆☆ (3)'),
              el('option', { value: '2' }, '★★☆☆☆ (2)'),
              el('option', { value: '1' }, '★☆☆☆☆ (1)'));
            const gComment = el('input', { type: 'text', maxLength: 300, placeholder: 'تعليقك (اختياري)' });
            const gErr = el('p', { class: 'error', role: 'alert' });
            const gForm = el('form', { class: 'editor', noValidate: true, style: 'margin-top:var(--space-2)' },
              el('div', { class: 'day-name' }, 'قيّم الخدمة بعد انتهائها'),
              el('div', { class: 'field' }, el('label', {}, 'رقم الموبايل المسجل بالتذكرة', gPhone)),
              el('div', { class: 'field' }, el('label', {}, 'التقييم', gRating)),
              el('div', { class: 'field grow' }, el('label', {}, 'تعليقك', gComment)),
              el('button', { type: 'submit', class: 'btn btn-small' }, 'إرسال التقييم'),
              gErr);
            gForm.addEventListener('submit', async (e) => {
              e.preventDefault();
              gErr.textContent = '';
              const rRes = await api.post('/api/reviews', {
                code: ticket.ticketCode,
                phone: gPhone.value,
                rating: Number(gRating.value),
                comment: gComment.value,
              });
              if (!rRes.ok) { gErr.textContent = rRes.message; return; }
              await render();
            });
            return gForm;
          })()
        : null;

      const ticketSection = ticket
        ? el('section', { class: 'sheet ticket', style: 'margin-bottom:var(--space-4)' },
            el('h2', {}, `تذكرة الطابور #${ticket.dailyNumber}`),
            el('strong', { class: 'ticket-code' }, ticket.ticketCode),
            el('span', { class: `status status-${ticket.status === 'done' ? 'done' : ticket.status === 'cancelled' || ticket.status === 'no_show' ? 'cancelled' : 'confirmed'}` },
              queue.QUEUE_STATUSES[ticket.status] || ticket.status),
            el('dl', { class: 'review', style: 'margin-top:var(--space-3)' },
              el('div', {}, el('dt', {}, 'الحلاق'), el('dd', {}, ticket.barberName)),
              el('div', {}, el('dt', {}, 'الخدمات'), el('dd', {}, (ticket.services || []).map((s) => s.serviceName).join(' + '))),
              el('div', {}, el('dt', {}, 'السعر'), el('dd', {}, money(ticket.pricePiasters))),
              ['waiting', 'called'].includes(ticket.status) && el('div', {}, el('dt', {}, 'قبلك في الطابور'), el('dd', {}, `${ticket.positionAhead} ${ticket.positionAhead === 1 ? 'عميل' : 'عملاء'}`)),
              ticket.estimatedStart !== null && ['waiting', 'called'].includes(ticket.status) &&
                el('div', {}, el('dt', {}, 'الوقت المتوقع'), el('dd', {}, `${time.format12(ticket.estimatedStart, { markOvernight: true })} (حوالي ${ticket.waitMinutes} دقيقة)`)),
            ),
            ticketReviewBox,
            el('div', { class: 'actions center' },
              el('button', {
                type: 'button',
                class: 'btn btn-outline btn-small',
                onclick: () => {
                  activeTicketCode = '';
                  render();
                },
              }, 'متابعة تذكرة تانية')),
          )
        : null;

      // Ticket lookup
      const lookupIn = el('input', { type: 'text', dir: 'ltr', placeholder: 'مثال: Q1234', value: activeTicketCode });
      const lookupErr = el('p', { class: 'error', role: 'alert' });
      const lookupForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' }, el('label', {}, 'معاك كود تذكرة؟ تابعه من هنا', lookupIn)),
        el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'عرض الدور'),
        lookupErr);
      lookupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        lookupErr.textContent = '';
        const code = lookupIn.value.trim().toUpperCase();
        if (!code) return;
        const t = await loadTicketDetails(code);
        if (!t) { lookupErr.textContent = 'مفيش تذكرة بالكود ده.'; return; }
        activeTicketCode = code;
        saveRecent('salon-recent-queue', { ticketCode: code }, 'ticketCode');
        render();
      });

      // Self join queue form (QR check-in)
      const activeServices = pubDb.services.filter((s) => s.isActive);
      const activeBarbers = pubDb.barbers.filter((b) => b.isActive);
      const svcBoxes = new Map(activeServices.map((s) => [s.id, el('input', { type: 'checkbox', value: String(s.id), checked: s.id === activeServices[0]?.id })]));
      const qBarber = el('select', {},
        el('option', { value: booking.ANY_BARBER }, 'أسرع حلاق فاضي'),
        ...activeBarbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const qName = el('input', { type: 'text', maxLength: 60, value: currentUser?.role === 'customer' ? currentUser.displayName : '' });
      const qPhone = el('input', { type: 'tel', dir: 'ltr', value: currentUser?.role === 'customer' ? (currentUser.phone || '') : '' });
      const qNotes = el('input', { type: 'text', maxLength: 180 });
      const qSummary = el('p', { class: 'hint', style: 'text-align:start' });
      const qErr = el('p', { class: 'error', role: 'alert' });
      const qBtn = el('button', { type: 'submit', class: 'btn', style: 'width:100%' }, 'احجز دورك في الطابور دلوقتي');

      function updateEstimate() {
        const ids = [...svcBoxes.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        if (!ids.length) {
          qSummary.textContent = 'اختار خدمة واحدة على الأقل.';
          return;
        }
        const bId = qBarber.value === booking.ANY_BARBER ? booking.ANY_BARBER : Number(qBarber.value);
        const est = queue.previewQueueJoin(pubDb, { barberId: bId, serviceIds: ids }, new Date());
        if (!est.ok) {
          qSummary.textContent = est.message;
          return;
        }
        const bName = activeBarbers.find((b) => b.id === est.best.barberId)?.name || '';
        qSummary.textContent = `المدة ${est.best.resolved.totalDuration} د • السعر ${money(est.best.resolved.totalPricePiasters)} • المتوقع مع ${bName} الساعة ${time.format12(est.best.estimatedStart, { markOvernight: true })} (انتظار ~${est.best.waitMinutes} د)`;
      }

      const joinForm = el('form', { class: 'sheet', noValidate: true },
        el('h2', {}, 'دخول الطابور دلوقتي (من غير ميعاد مسبق)'),
        el('div', { class: 'choices', style: 'margin-bottom:var(--space-3)' },
          activeServices.map((s) =>
            el('label', { class: 'choice' },
              svcBoxes.get(s.id),
              el('span', {}, el('span', {}, s.name, el('small', {}, `${s.durationMin} دقيقة`)), el('b', {}, money(s.pricePiasters)))))),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', qBarber)),
        el('div', { class: 'field' }, el('label', {}, 'اسمك', qName)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل (اختياري لمتابعة دورك)', qPhone)),
        el('div', { class: 'field' }, el('label', {}, 'ملاحظات (اختياري)', qNotes)),
        qSummary,
        qErr,
        qBtn);

      joinForm.addEventListener('change', updateEstimate);
      updateEstimate();

      joinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        qErr.textContent = '';
        const ids = [...svcBoxes.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        if (!ids.length) { qErr.textContent = 'اختار خدمة واحدة على الأقل.'; return; }
        qBtn.disabled = true;
        const res = await api.post('/api/queue/join', {
          name: qName.value,
          phone: qPhone.value,
          barberId: qBarber.value,
          serviceIds: ids,
          notes: qNotes.value,
        });
        qBtn.disabled = false;
        if (!res.ok) { qErr.textContent = res.message; return; }
        activeTicketCode = res.entry.ticketCode;
        saveRecent('salon-recent-queue', { ticketCode: activeTicketCode }, 'ticketCode');
        history.replaceState(null, '', `/?page=queue&ticket=${encodeURIComponent(activeTicketCode)}`);
        await render();
      });

      // Live board per barber
      const boardCards = (boardData.barbers || []).map((b) =>
        el('div', { class: 'sheet' },
          el('h3', { style: 'color:var(--ink)' }, b.name, ' ',
            el('span', { class: `status ${b.isWorking ? 'status-done' : 'status-cancelled'}` }, b.isWorking ? `${b.waitingCount} في الطابور` : 'غير متاح اليوم')),
          b.items.length
            ? el('ul', { class: 'rows' }, b.items.map((item) =>
                el('li', { class: 'row' },
                  el('div', { class: 'row-time' }, `#${item.dailyNumber}`, el('small', {}, item.ticketCode)),
                  el('div', { class: 'row-info' },
                    el('p', {}, el('span', { class: 'status status-confirmed' }, queue.QUEUE_STATUSES[item.status] || item.status)),
                    el('p', { class: 'meta' }, `متوقع ${time.format12(item.estimatedStart, { markOvernight: true })} • انتظار ${item.waitMinutes} د`)))))
            : el('p', { class: 'hint' }, b.isWorking ? 'الكرسي فاضي دلوقتي!' : 'إجازة اليوم.')));

      root.replaceChildren(...[
        el('h1', {}, 'الطابور المباشر'),
        ticketSection,
        lookupForm,
        el('div', { class: 'stats-grid', style: 'margin-top:var(--space-3)' }, boardCards),
        joinForm,
      ].filter(Boolean));
    }

    await render();
    api.subscribe(() => {
      const active = document.activeElement;
      if (active && active.closest('form')) return;
      render();
    });
  };
})(globalThis.Salon);
