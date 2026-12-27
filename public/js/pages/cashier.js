(function (Salon) {
  Salon.pages.cashier = async () => {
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
    const { time, booking, queue, shop, validation, api } = Salon;

    let currentUser = null;
    let stateData = null;
    let businessDate = time.toDateKey(new Date());

    const authBox = $('#cashier-auth');
    const appBox = $('#cashier-app');

    async function loadState({ fromSync = false } = {}) {
      if (!currentUser) return;
      if (currentUser.mustChangePassword) {
        appBox.replaceChildren(
          el('div', { class: 'sheet' },
            el('h2', {}, 'تغيير كلمة المرور المؤقتة'),
            el('p', { class: 'notice notice-warn' }, 'لازم تغير كلمة المرور المؤقتة الأول قبل الشغل.'),
            renderPasswordForm(async () => {
              const me = await api.get('/api/auth/me');
              if (me.ok) currentUser = me.user;
              await renderView();
            })),
        );
        return;
      }

      const res = await api.get('/api/cashier/state');
      if (!res.ok) {
        if (res.error === 'AUTH_REQUIRED' || res.error === 'FORBIDDEN') {
          currentUser = null;
          renderView();
        }
        return;
      }
      if (fromSync) {
        const active = document.activeElement;
        if (active && active.closest('form') && appBox.contains(active)) return;
      }

      stateData = res.data;
      businessDate = res.businessDate;
      applySalonBranding(stateData.salon);
      renderApp();
    }

    function renderApp() {
      const db = stateData;
      const barberName = (id) => db.barbers.find((b) => b.id === id)?.name || '';
      const serviceName = (id) => db.services.find((s) => s.id === id)?.name || '';

      const activeBarbers = db.barbers.filter((b) => b.isActive);
      const activeServices = db.services.filter((s) => s.isActive);
      const activeProducts = db.products.filter((p) => p.isActive !== false);
      const billedIds = new Set(db.sales.map((s) => s.appointmentId).filter(Boolean));
      const todayAppointments = db.appointments
        .filter((a) => a.date === businessDate)
        .sort((a, b) => a.start - b.start);

      const userBar = el('div', { class: 'user-bar' },
        el('div', { class: 'user-bar-info' },
          el('strong', {}, currentUser.displayName),
          el('span', { class: 'status status-confirmed' }, currentUser.role === 'admin' ? 'مدير' : 'كاشير / استقبال')),
        el('div', { class: 'user-bar-actions' },
          currentUser.role === 'admin' && el('a', { class: 'btn btn-outline btn-small', href: '/?page=admin' }, 'لوحة المدير'),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => {
              await api.post('/api/auth/logout');
              currentUser = null;
              renderView();
            },
          }, 'تسجيل الخروج')));

      // Notifications & Waitlist alerts
      const unreadNotifs = (db.notifications || []).filter((n) => !n.isRead);
      const notifBanner = unreadNotifs.length
        ? el('div', { class: 'notice notice-warn' },
            unreadNotifs.map((n) => el('p', {}, el('strong', {}, `${n.title}: `), n.body)),
            el('button', {
              type: 'button',
              class: 'btn btn-outline btn-small',
              onclick: async () => {
                await api.post('/api/cashier/notifications/read');
                await loadState();
              },
            }, 'تمت القراءة'))
        : null;

      // Reception Walk-in Queue Check-in + QR display
      const qBarber = el('select', {},
        el('option', { value: booking.ANY_BARBER }, 'أسرع حلاق فاضي'),
        ...activeBarbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const qSvcChecks = new Map(activeServices.map((s) => [s.id, el('input', { type: 'checkbox', value: String(s.id), checked: s.id === activeServices[0]?.id })]));
      const qName = el('input', { type: 'text', maxLength: 60 });
      const qPhone = el('input', { type: 'tel', dir: 'ltr', placeholder: 'اختياري' });
      const qErr = el('p', { class: 'error', role: 'alert' });
      const qForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' },
          el('label', {}, 'الخدمات',
            el('div', { class: 'nudge', style: 'justify-content:flex-start' },
              activeServices.map((s) => el('label', { class: 'check' }, qSvcChecks.get(s.id), `${s.name} (${money(s.pricePiasters)})`))))),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', qBarber)),
        el('div', { class: 'field' }, el('label', {}, 'اسم الزبون', qName)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل', qPhone)),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'إدخال للطابور'),
        qErr);
      qForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        qErr.textContent = '';
        const ids = [...qSvcChecks.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        if (!ids.length) { qErr.textContent = 'اختار خدمة واحدة على الأقل.'; return; }
        const res = await api.post('/api/cashier/queue/join', {
          name: qName.value,
          phone: qPhone.value,
          barberId: qBarber.value,
          serviceIds: ids,
        });
        if (!res.ok) { qErr.textContent = res.message; return; }
        await loadState();
      });

      const queueRows = (db.queueEntries || []).map((q) => {
        const svcLabel = (q.services || []).map((s) => s.serviceName).join(' + ');
        const qSel = el('select', {}, Object.entries(queue.QUEUE_STATUSES).map(([k, v]) => el('option', { value: k }, v)));
        qSel.value = q.status;
        qSel.addEventListener('change', async () => {
          await api.patch(`/api/cashier/queue/${q.id}/status`, { status: qSel.value });
          await loadState();
        });
        const waQueue = q.phone && ['waiting', 'called'].includes(q.status)
          ? Salon.ui.waButton('واتساب دورك قرب', 'queue_soon', {
              salonName: db.salon.name,
              customerName: q.customerName,
              barberName: q.barberName || barberName(q.barberId),
              ticketCode: q.ticketCode,
              phone: q.phone,
            })
          : null;
        return el('li', { class: `row${q.status === 'cancelled' ? ' is-cancelled' : ''}` },
          el('div', { class: 'row-time' }, `#${q.dailyNumber}`, el('small', {}, q.ticketCode)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, q.customerName), ' ', el('span', { class: 'status status-confirmed' }, queue.QUEUE_STATUSES[q.status] || q.status)),
            el('p', { class: 'meta' }, `${svcLabel} • ${q.barberName || barberName(q.barberId)} • ${money(q.pricePiasters)}`),
            q.estimatedStart !== undefined && ['waiting', 'called'].includes(q.status) &&
              el('p', { class: 'meta' }, `متوقع ${time.format12(q.estimatedStart, { markOvernight: true })} • انتظار ${q.waitMinutes} د`)),
          el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, waQueue, qSel));
      });

      // Pending deposits
      const pendingDeposits = db.appointments.filter((a) => a.status === 'pending_deposit' && a.depositRequiredPiasters > 0);
      const depositRows = pendingDeposits.map((a) =>
        el('li', { class: 'row' },
          el('div', { class: 'row-time' }, money(a.depositRequiredPiasters), el('small', {}, a.code)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, a.customerName), ' ', statusBadge(a.status)),
            el('p', { class: 'meta' }, `${a.depositMethod || 'لم يُرسل التحويل بعد'}${a.depositReference ? ` • مرجع: ${a.depositReference}` : ''} • ${longDate(a.date)} ${time.format12(a.start)}`)),
          el('div', { class: 'row-action' },
            el('button', {
              type: 'button',
              class: 'btn btn-small',
              onclick: async () => {
                await api.post(`/api/cashier/appointments/${a.id}/deposit`, { approve: true });
                await loadState();
              },
            }, 'تأكيد العربون'),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: async () => {
                await api.post(`/api/cashier/appointments/${a.id}/deposit`, { approve: false, reason: 'لم يصل التحويل' });
                await loadState();
              },
            }, 'رفض'))));

      // Walk-in booking form (with multi-service)
      const wBarber = el('select', {},
        el('option', { value: booking.ANY_BARBER }, 'أي حلاق فاضي'),
        ...activeBarbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const wSvcChecks = new Map(activeServices.map((s) => [s.id, el('input', { type: 'checkbox', value: String(s.id), checked: s.id === activeServices[0]?.id })]));
      const wDate = el('input', { type: 'date', value: businessDate, min: businessDate });
      const wStart = el('select', {});
      const wName = el('input', { type: 'text', maxLength: 60 });
      const wPhone = el('input', { type: 'tel', dir: 'ltr' });
      const wErr = el('p', { class: 'error', role: 'alert' });

      function fillWalkinSlots() {
        const bId = wBarber.value === booking.ANY_BARBER ? booking.ANY_BARBER : Number(wBarber.value);
        const ids = [...wSvcChecks.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        const slots = ids.length
          ? booking.availableSlots(db, { barberId: bId, serviceIds: ids, date: wDate.value }, new Date())
          : [];
        wStart.replaceChildren(...(slots.length ? slots.map((s) => el('option', { value: String(s) }, time.format12(s, { markOvernight: true }))) : [el('option', { value: '' }, 'مفيش مواعيد')]));
      }
      [wBarber, wDate].forEach((c) => c.addEventListener('change', fillWalkinSlots));
      wSvcChecks.forEach((box) => box.addEventListener('change', fillWalkinSlots));
      fillWalkinSlots();

      const walkinForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' },
          el('label', {}, 'الخدمات',
            el('div', { class: 'nudge', style: 'justify-content:flex-start' },
              activeServices.map((s) => el('label', { class: 'check' }, wSvcChecks.get(s.id), s.name))))),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', wBarber)),
        el('div', { class: 'field' }, el('label', {}, 'اليوم', wDate)),
        el('div', { class: 'field' }, el('label', {}, 'الساعة', wStart)),
        el('div', { class: 'field' }, el('label', {}, 'اسم العميل', wName)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل', wPhone)),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'تسجيل حجز مسبق'),
        wErr);

      walkinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        wErr.textContent = '';
        const ids = [...wSvcChecks.entries()].filter(([, box]) => box.checked).map(([id]) => id);
        const res = await api.post('/api/cashier/bookings', {
          name: wName.value,
          phone: wPhone.value,
          barberId: wBarber.value,
          serviceIds: ids,
          date: wDate.value,
          start: Number(wStart.value || -1),
        });
        if (!res.ok) { wErr.textContent = res.message; return; }
        await loadState();
      });

      // Cash drawer section
      const ds = db.drawerSummary || shop.computeDrawerSummary(db, businessDate);
      const drawerErr = el('p', { class: 'error', role: 'alert' });
      let drawerCard;
      if (!ds.drawer) {
        const openIn = el('input', { type: 'number', value: '0', min: '0', step: '1' });
        const openBtn = el('button', { type: 'submit', class: 'btn btn-small' }, 'فتح اليومية');
        const openF = el('form', { class: 'editor', noValidate: true },
          el('div', { class: 'field' }, el('label', {}, 'رصيد بداية الدرج (ج.م)', openIn)),
          openBtn,
          drawerErr);
        openF.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (openBtn.disabled) return;
          openBtn.disabled = true;
          drawerErr.textContent = '';
          try {
            const r = await api.post('/api/cashier/drawer/open', {
              businessDate,
              openingBalancePiasters: validation.egpToPiasters(openIn.value || '0'),
            });
            if (!r.ok) { drawerErr.textContent = r.message; return; }
            await loadState();
          } finally {
            openBtn.disabled = false;
          }
        });
        drawerCard = el('section', { class: 'sheet' }, el('h2', {}, `درج الكاشير (${longDate(businessDate)})`), openF);
      } else if (ds.drawer.status === 'closed') {
        drawerCard = el('section', { class: 'sheet' },
          el('h2', {}, `تقفيل اليومية (${longDate(businessDate)}) — مقفولة`),
          el('p', {}, `المتوقع: ${money(ds.drawer.expectedCashPiasters)} • الفعلي: ${money(ds.drawer.actualCashPiasters)} • الفرق: ${money(ds.drawer.variancePiasters)} • بواسطة: ${ds.drawer.closedByName}`));
      } else {
        const actIn = el('input', { type: 'number', value: String(validation.piastersToEgp(ds.expectedCashPiasters)), min: '0', step: '0.5' });
        const noteIn = el('input', { type: 'text', placeholder: 'ملاحظات التقفيل' });
        const closeBtn = el('button', { type: 'submit', class: 'btn btn-danger btn-small' }, 'تقفيل اليومية');
        const closeF = el('form', { class: 'editor', noValidate: true },
          el('div', { class: 'field' }, el('label', {}, 'الجرد الفعلي في الدرج (ج.م)', actIn)),
          el('div', { class: 'field' }, el('label', {}, 'ملاحظة', noteIn)),
          closeBtn,
          drawerErr);
        closeF.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (closeBtn.disabled) return;
          closeBtn.disabled = true;
          drawerErr.textContent = '';
          try {
            const r = await api.post('/api/cashier/drawer/close', {
              businessDate,
              actualCashPiasters: validation.egpToPiasters(actIn.value || '0'),
              notes: noteIn.value,
            });
            if (!r.ok) { drawerErr.textContent = r.message; return; }
            await loadState();
          } finally {
            closeBtn.disabled = false;
          }
        });
        drawerCard = el('section', { class: 'sheet' },
          el('h2', {}, `درج الكاشير (${longDate(businessDate)}) — مفتوحة`),
          el('p', { class: 'hint' }, `بداية: ${money(ds.openingBalancePiasters)} • مبيعات كاش: ${money(ds.cashSalesPiasters)} • المتوقع بالدرج: ${money(ds.expectedCashPiasters)}`),
          closeF);
      }

      // Checkout form (appointment OR queue entry, split payment, tip)
      const billedQueueIds = new Set(db.sales.filter((s) => !s.isVoided).map((s) => s.queueEntryId).filter(Boolean));
      const billableAppts = todayAppointments.filter((a) => ['confirmed', 'in_progress', 'done'].includes(a.status) && !billedIds.has(a.id));
      const billableQueue = (db.queueEntries || []).filter((q) => ['waiting', 'called', 'in_progress', 'done'].includes(q.status) && !billedQueueIds.has(q.id));

      const cAppt = el('select', {},
        el('option', { value: '' }, 'زبون مباشر بدون حجز/طابور'),
        ...billableAppts.map((a) => el('option', { value: `appt:${a.id}` }, `حجز ${time.format12(a.start)} • ${a.customerName}`)),
        ...billableQueue.map((q) => el('option', { value: `queue:${q.id}` }, `طابور #${q.dailyNumber} • ${q.customerName}`)));
      const cBarber = el('select', {}, ...activeBarbers.map((b) => el('option', { value: String(b.id) }, b.name)));
      const cName = el('input', { type: 'text' });
      const cPhone = el('input', { type: 'tel', dir: 'ltr' });
      const cPayment = el('select', {}, ...Object.entries(shop.PAYMENTS).map(([k, v]) => el('option', { value: k }, v)));
      const cDiscount = el('input', { type: 'number', value: '0', min: '0', step: '0.5' });
      const cTip = el('input', { type: 'number', value: '0', min: '0', step: '0.5' });
      const cRedeem = el('input', { type: 'checkbox', name: 'redeemLoyalty' });
      const cLoyaltyHint = el('span', { class: 'hint', style: 'margin:0' });
      const cSplitCash = el('input', { type: 'number', value: '0', min: '0', step: '0.5' });
      const cSplitCard = el('input', { type: 'number', value: '0', min: '0', step: '0.5' });
      const cSplitWallet = el('input', { type: 'number', value: '0', min: '0', step: '0.5' });
      const cSplitBox = el('div', { class: 'toolbar', style: 'flex-basis:100%' },
        el('div', { class: 'field' }, el('label', {}, 'كاش (ج.م)', cSplitCash)),
        el('div', { class: 'field' }, el('label', {}, 'فيزا (ج.م)', cSplitCard)),
        el('div', { class: 'field' }, el('label', {}, 'محفظة (ج.م)', cSplitWallet)));
      cSplitBox.hidden = true;
      cPayment.addEventListener('change', () => { cSplitBox.hidden = cPayment.value !== 'split'; });
      const cErr = el('p', { class: 'error', role: 'alert' });
      const cTotal = el('p', { class: 'day-name', role: 'status' });

      const svcInputs = new Map(activeServices.map((s) => [s.id, el('input', { type: 'number', min: '0', placeholder: '0' })]));
      const prodInputs = new Map(activeProducts.map((p) => [p.id, el('input', { type: 'number', min: '0', placeholder: '0' })]));

      function getTarget() {
        const v = cAppt.value;
        if (v.startsWith('appt:')) return billableAppts.find((a) => a.id === Number(v.slice(5)));
        if (v.startsWith('queue:')) return billableQueue.find((q) => q.id === Number(v.slice(6)));
        return null;
      }

      function updateCheckoutTotal() {
        const selected = getTarget();
        const phoneKey = validation.normalizePhone(cPhone.value || selected?.phone || '');
        const prof = phoneKey ? (db.customerProfiles || []).find((cp) => cp.phone === phoneKey) : null;
        if (db.salon?.loyaltyEnabled && prof) {
          const targetV = Number(db.salon.loyaltyTargetVisits) || 10;
          cLoyaltyHint.textContent = prof.loyaltyStamps >= targetV
            ? `نقاط العميل: ${prof.loyaltyStamps}/${targetV} (مستحق مكافأة الولاء!)`
            : `نقاط العميل: ${prof.loyaltyStamps}/${targetV}`;
        } else {
          cLoyaltyHint.textContent = '';
        }
        let sub = 0;
        for (const s of activeServices) {
          const q = Number(svcInputs.get(s.id).value || 0);
          const refSvc = selected?.services?.find((x) => x.serviceId === s.id);
          const p = refSvc && q === 1 ? refSvc.pricePiasters : (selected && selected.serviceId === s.id && q === 1 ? selected.pricePiasters : s.pricePiasters);
          sub += p * q;
        }
        for (const p of activeProducts) {
          const q = Number(prodInputs.get(p.id).value || 0);
          sub += p.pricePiasters * q;
        }
        const disc = validation.egpToPiasters(cDiscount.value || '0');
        const tip = validation.egpToPiasters(cTip.value || '0');
        const net = Math.max(0, sub - (Number.isInteger(disc) ? disc : 0));
        const dep = selected && selected.depositStatus === 'verified' ? Math.min(net, selected.depositRequiredPiasters || 0) : 0;
        const due = Math.max(0, net - dep) + (Number.isInteger(tip) ? tip : 0);
        cTotal.textContent = `الصافي: ${money(net)}${dep ? ` • مدفوع أونلاين ${money(dep)}` : ''} • المطلوب: ${money(due)}`;
      }

      cAppt.addEventListener('change', () => {
        const selected = getTarget();
        const svcSet = new Set(selected?.serviceIds || (selected?.serviceId ? [selected.serviceId] : []));
        for (const s of activeServices) svcInputs.get(s.id).value = svcSet.has(s.id) ? '1' : '';
        cName.value = selected?.customerName || '';
        cPhone.value = selected?.phone || '';
        if (selected) cBarber.value = String(selected.barberId);
        updateCheckoutTotal();
      });

      const checkoutSubmitBtn = el('button', { type: 'submit', class: 'btn btn-small' }, 'إصدار فاتورة');
      const checkoutForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field grow' }, el('label', {}, 'الحجز أو الطابور', cAppt)),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق', cBarber)),
        el('div', { class: 'field' }, el('label', {}, 'العميل', cName)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل', cPhone)),
        ...activeServices.map((s) => el('div', { class: 'field' }, el('label', {}, `${s.name} (${money(s.pricePiasters)})`, svcInputs.get(s.id)))),
        ...activeProducts.map((p) => el('div', { class: 'field' }, el('label', {}, `${p.name} (${money(p.pricePiasters)})`, prodInputs.get(p.id)))),
        el('div', { class: 'field' }, el('label', {}, 'الخصم (ج.م)', cDiscount)),
        el('div', { class: 'field' }, el('label', {}, 'إكرامية للحلاق (ج.م)', cTip)),
        db.salon?.loyaltyEnabled && el('label', { class: 'check' }, cRedeem, 'تطبيق مكافأة الولاء إن وُجدت ', cLoyaltyHint),
        el('div', { class: 'field' }, el('label', {}, 'الدفع', cPayment)),
        cSplitBox,
        cTotal,
        checkoutSubmitBtn,
        cErr);

      checkoutForm.addEventListener('input', updateCheckoutTotal);
      updateCheckoutTotal();

      checkoutForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (checkoutSubmitBtn.disabled) return;
        checkoutSubmitBtn.disabled = true;
        cErr.textContent = '';
        const v = cAppt.value;
        const payMode = cPayment.value;
        try {
          const res = await api.post('/api/cashier/sales', {
            appointmentId: v.startsWith('appt:') ? Number(v.slice(5)) : null,
            queueEntryId: v.startsWith('queue:') ? Number(v.slice(6)) : null,
            barberId: Number(cBarber.value),
            customerName: cName.value,
            phone: cPhone.value,
            services: activeServices.map((s) => [s.id, svcInputs.get(s.id).value]),
            products: activeProducts.map((p) => [p.id, prodInputs.get(p.id).value]),
            discountPiasters: validation.egpToPiasters(cDiscount.value || '0'),
            redeemLoyalty: cRedeem.checked,
            tipPiasters: validation.egpToPiasters(cTip.value || '0'),
            payment: payMode,
            payments: payMode === 'split'
              ? [
                  { method: 'cash', amountPiasters: validation.egpToPiasters(cSplitCash.value || '0') },
                  { method: 'card', amountPiasters: validation.egpToPiasters(cSplitCard.value || '0') },
                  { method: 'wallet', amountPiasters: validation.egpToPiasters(cSplitWallet.value || '0') },
                ]
              : null,
            idempotencyKey: `csale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          });
          if (!res.ok) { cErr.textContent = res.message; return; }
          await loadState();
        } finally {
          checkoutSubmitBtn.disabled = false;
        }
      });

      const apptRows = todayAppointments.map((a) => {
        const isBilled = billedIds.has(a.id);
        const sel = el('select', { disabled: isBilled },
          Object.entries(booking.STATUSES).map(([k, v]) => el('option', { value: k }, v)));
        sel.value = a.status;
        sel.addEventListener('change', async () => {
          await api.patch(`/api/cashier/appointments/${a.id}/status`, { status: sel.value });
          await loadState();
        });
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
        const waConfirm = a.status === 'confirmed' ? Salon.ui.waButton('واتساب تأكيد', 'confirm', waCtx) : null;
        const waRemind = a.status === 'confirmed' ? Salon.ui.waButton('واتساب تذكير', 'remind', waCtx) : null;
        return el('li', { class: `row${a.status === 'cancelled' ? ' is-cancelled' : ''}` },
          el('div', { class: 'row-time' }, time.format12(a.start)),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, a.customerName), ' ', statusBadge(a.status), isBilled && el('span', { class: 'status status-done', style: 'margin-inline-start:6px' }, 'مدفوع')),
            el('p', { class: 'meta' }, `${svcLabel} • ${barberName(a.barberId)} • ${money(a.pricePiasters)}`)),
          el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, waConfirm, waRemind, sel));
      });

      const salesRows = [...db.sales].reverse().map((s) =>
        el('li', { class: 'row' },
          el('div', { class: 'row-time' }, money(s.totalPiasters)),
          el('div', { class: 'row-info' },
            el('p', {}, s.lines.map((l) => `${l.name} × ${l.qty}`).join('، ')),
            el('p', { class: 'meta' }, `فاتورة #${s.id} • ${shop.PAYMENTS[s.payment]}${s.customerName ? ` • ${s.customerName}` : ''}`))));

      const qrCard = el('section', { class: 'sheet', style: 'text-align:center' },
        el('h2', {}, 'QR الطابور للزبون الواقف'),
        el('p', { class: 'hint' }, 'العميل يمسح الكود بالموبايل علشان يدخل الطابور ويشوف دوره.'),
        el('img', { src: '/api/queue/qr.svg', alt: 'QR دخول الطابور', style: 'background:#fff; padding:8px; border-radius:12px; max-width:180px' }));

      appBox.replaceChildren(...[
        userBar,
        notifBanner,
        drawerCard,
        pendingDeposits.length > 0 && el('section', { class: 'sheet' }, el('h2', {}, 'تأكيد العربون المعلق'), el('ul', { class: 'rows' }, depositRows)),
        el('section', { class: 'sheet' }, el('h2', {}, `طابور الاستقبال (${longDate(businessDate)})`), qForm, el('ul', { class: 'rows', style: 'margin-top:var(--space-3)' }, ...(queueRows.length ? queueRows : [el('li', { class: 'empty' }, 'مفيش حد في الطابور دلوقتي.')]))),
        qrCard,
        el('section', { class: 'sheet' }, el('h2', {}, `تحصيل فاتورة (${longDate(businessDate)})`), checkoutForm),
        el('section', { class: 'sheet' }, el('h2', {}, 'تسجيل حجز مسبق'), walkinForm),
        el('section', { class: 'sheet' }, el('h2', {}, 'مواعيد اليوم'), el('ul', { class: 'rows' }, ...(apptRows.length ? apptRows : [el('li', { class: 'empty' }, 'مفيش مواعيد اليوم.')]))),
        el('section', { class: 'sheet' }, el('h2', {}, 'فواتير اليوم'), el('ul', { class: 'rows' }, ...(salesRows.length ? salesRows : [el('li', { class: 'empty' }, 'مفيش فواتير النهارده لسه.')]))),
      ].filter(Boolean));
    }

    function renderView() {
      if (!currentUser) {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(renderLoginCard({
          title: 'دخول الكاشير والاستقبال',
          subtitle: 'خاص بالكاشير وصاحب الصالون فقط.',
          onSuccess: async (user) => {
            currentUser = user;
            renderView();
          },
        }));
        return;
      }
      if (!['cashier', 'admin'].includes(currentUser.role)) {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(
          el('div', { class: 'sheet login-sheet' },
            el('h2', {}, 'غير مصرح'),
            el('p', { class: 'hint' }, 'الشاشة دي للكاشير أو المدير فقط.'),
            el('button', {
              type: 'button',
              class: 'btn btn-danger',
              onclick: async () => {
                await api.post('/api/auth/logout');
                currentUser = null;
                renderView();
              },
            }, 'تسجيل الخروج')),
        );
        return;
      }
      authBox.hidden = true;
      appBox.hidden = false;
      loadState();
    }

    const me = await api.get('/api/auth/me');
    if (me.ok) {
      if (!me.setupCompleted) { location.replace('/?page=setup'); return; }
      currentUser = me.user;
    }
    renderView();
    api.subscribe(() => {
      if (currentUser && ['cashier', 'admin'].includes(currentUser.role)) loadState({ fromSync: true });
    });
  };
})(globalThis.Salon);
