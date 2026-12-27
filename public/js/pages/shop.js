(function (Salon) {
  Salon.pages.shop = ({ getDb, refresh }) => {
    const { $, el, money, longDate, definitionList } = Salon.ui;
    const { shop, time, validation, booking, api } = Salon;

    let reportFrom = '';
    let reportTo = '';
    let payrollFrom = '';
    let payrollTo = '';
    let selectedStatementBarberId = '';
    let customerSearch = '';

    const field = (label, control, cls = '') => el('div', { class: `field ${cls}` }, el('label', {}, label, control));
    const input = (name, type, value = '', extra = {}) =>
      el('input', { name, type, value: String(value ?? ''), min: type === 'number' ? '0' : null, ...extra });
    const select = (name, options) =>
      el('select', { name }, options.map(([value, text]) => el('option', { value: String(value) }, text)));

    const row = (title, info, action) =>
      el('li', { class: 'row' },
        el('div', { class: 'row-time' }, title),
        el('div', { class: 'row-info' }, info),
        action && el('div', { class: 'row-action' }, action));

    const list = (rows, empty) =>
      el('ul', { class: 'rows' }, rows.length ? rows : el('li', { class: 'empty' }, empty));

    function form(fields, button, submit) {
      const error = el('p', { class: 'error', role: 'alert' });
      const btn = el('button', { type: 'submit', class: 'btn btn-small' }, button);
      const node = el('form', { class: 'editor', noValidate: true },
        fields.flat(),
        btn,
        error);
      let inFlight = false;
      node.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (inFlight) return;
        inFlight = true;
        btn.disabled = true;
        error.textContent = '';
        try {
          const res = await submit(node.elements);
          if (res.ok) await refresh();
          else error.textContent = res.message;
        } finally {
          inFlight = false;
          btn.disabled = false;
        }
      });
      return node;
    }

    function printSaleReceipt(db, sale) {
      const { escapeHtml } = Salon.ui;
      const barber = db.barbers.find((b) => b.id === sale.barberId)?.name || '';
      const receiptWin = window.open('', '_blank', 'width=420,height=640');
      if (!receiptWin) return;
      const rowsHtml = sale.lines
        .map((l) => `<tr><td>${escapeHtml(l.name)}</td><td>${l.qty}</td><td>${escapeHtml(money(l.pricePiasters * l.qty))}</td></tr>`)
        .join('');
      const payDetails = Array.isArray(sale.payments) && sale.payments.length > 1
        ? sale.payments.map((p) => `${shop.SINGLE_PAYMENTS[p.method] || p.method}: ${money(p.amountPiasters)}`).join(' + ')
        : (shop.PAYMENTS[sale.payment] || sale.payment);
      const doc = receiptWin.document;
      doc.open();
      doc.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>فاتورة ${sale.id}</title><style>body{font-family:Tahoma,sans-serif;padding:20px;line-height:1.7}h1{font-size:18px;margin:0 0 8px}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border-bottom:1px solid #ddd;padding:6px 4px;text-align:start}hr{border:0;border-top:1px dashed #999}</style></head><body><h1>${escapeHtml(db.salon.name)}</h1><p>فاتورة رقم: ${sale.id}${sale.isVoided ? ' (ملغاة)' : ''}<br>التاريخ: ${escapeHtml(sale.date)}<br>الحلاق: ${escapeHtml(barber)}${sale.customerName ? `<br>العميل: ${escapeHtml(sale.customerName)}` : ''}<br>الدفع: ${escapeHtml(payDetails)}</p><table><thead><tr><th>البند</th><th>الكمية</th><th>الإجمالي</th></tr></thead><tbody>${rowsHtml}</tbody></table>${sale.discountPiasters ? `<p>الخصم: ${escapeHtml(money(sale.discountPiasters))}</p>` : ''}${sale.loyaltyDiscountPiasters ? `<p>خصم الولاء: ${escapeHtml(money(sale.loyaltyDiscountPiasters))}</p>` : ''}${sale.depositAppliedPiasters ? `<p>عربون مدفوع مسبقاً: ${escapeHtml(money(sale.depositAppliedPiasters))}</p>` : ''}${sale.tipPiasters ? `<p>إكرامية الحلاق: ${escapeHtml(money(sale.tipPiasters))}</p>` : ''}<h2>الصافي: ${escapeHtml(money(sale.totalPiasters))}</h2><hr><p>شكراً لزيارتكم</p></body></html>`);
      doc.close();
      receiptWin.focus();
      receiptWin.print();
    }

    function drawerSection(db, businessDate, prefix = '/api/admin') {
      const ds = db.drawerSummary || shop.computeDrawerSummary(db, businessDate);
      const drawer = ds.drawer;
      const err = el('p', { class: 'error', role: 'alert' });

      if (!drawer) {
        const openIn = el('input', { type: 'number', value: '0', min: '0', step: '1' });
        const openBtn = el('button', { type: 'submit', class: 'btn btn-small' }, 'فتح اليومية');
        const openForm = el('form', { class: 'editor', noValidate: true },
          field('رصيد بداية الدرج (ج.م)', openIn),
          openBtn,
          err);
        openForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (openBtn.disabled) return;
          openBtn.disabled = true;
          err.textContent = '';
          try {
            const res = await api.post(`${prefix}/drawer/open`, {
              businessDate,
              openingBalancePiasters: validation.egpToPiasters(openIn.value || '0'),
            });
            if (!res.ok) { err.textContent = res.message; return; }
            await refresh();
          } finally {
            openBtn.disabled = false;
          }
        });
        return el('section', { class: 'sheet', style: 'margin-bottom:var(--space-3)' },
          el('h2', {}, `درج الكاشير (${longDate(businessDate)}) — لم تُفتح اليومية بعد`),
          el('p', { class: 'hint' }, `مبيعات كاش مسجلة قبل الفتح: ${money(ds.cashSalesPiasters)}`),
          openForm);
      }

      if (drawer.status === 'closed') {
        return el('section', { class: 'sheet', style: 'margin-bottom:var(--space-3)' },
          el('h2', {}, `تقفيل اليومية (${longDate(businessDate)}) — مقفولة`),
          definitionList([
            ['رصيد البداية', money(drawer.openingBalancePiasters)],
            ['مبيعات الكاش', money(drawer.cashSalesPiasters)],
            ['مبيعات الفيزا / المحفظة', `${money(drawer.cardSalesPiasters)} / ${money(drawer.walletSalesPiasters)}`],
            ['مصروفات وسلف من الدرج', money(drawer.cashExpensesPiasters + drawer.cashLedgerOutPiasters)],
            ['المتوقع في الدرج', money(drawer.expectedCashPiasters)],
            ['الفعلي في الدرج', money(drawer.actualCashPiasters)],
            ['الفرق (عجز / زيادة)', money(drawer.variancePiasters)],
            ['قفل بواسطة', drawer.closedByName || '—'],
          ]));
      }

      const actualIn = el('input', { type: 'number', value: String(validation.piastersToEgp(ds.expectedCashPiasters)), min: '0', step: '0.5' });
      const notesIn = el('input', { type: 'text', placeholder: 'ملاحظات التقفيل (اختياري)', maxLength: 200 });
      const closeBtn = el('button', { type: 'submit', class: 'btn btn-danger btn-small' }, 'تقفيل اليومية');
      const closeForm = el('form', { class: 'editor', noValidate: true },
        field('الجرد الفعلي في الدرج (ج.م)', actualIn),
        field('ملاحظة', notesIn),
        closeBtn,
        err);
      closeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (closeBtn.disabled) return;
        closeBtn.disabled = true;
        err.textContent = '';
        try {
          const res = await api.post(`${prefix}/drawer/close`, {
            businessDate,
            actualCashPiasters: validation.egpToPiasters(actualIn.value || '0'),
            notes: notesIn.value,
          });
          if (!res.ok) { err.textContent = res.message; return; }
          await refresh();
        } finally {
          closeBtn.disabled = false;
        }
      });

      return el('section', { class: 'sheet', style: 'margin-bottom:var(--space-3)' },
        el('h2', {}, `درج الكاشير (${longDate(businessDate)}) — مفتوحة`),
        definitionList([
          ['رصيد البداية', money(ds.openingBalancePiasters)],
          ['مبيعات الكاش', money(ds.cashSalesPiasters)],
          ['مبيعات الفيزا / المحفظة', `${money(ds.cardSalesPiasters)} / ${money(ds.walletSalesPiasters)}`],
          ['مصروفات نقدية', money(ds.cashExpensesPiasters)],
          ['سلف/صرف من الدرج', money(ds.cashLedgerOutPiasters)],
          ['الكاش المتوقع دلوقتي', money(ds.expectedCashPiasters)],
        ]),
        closeForm);
    }

    function cashier(db) {
      const today = booking.currentBusinessDate(db, new Date());
      const billedApptIds = new Set(db.sales.filter((s) => !s.isVoided).map((s) => s.appointmentId).filter(Boolean));
      const billedQueueIds = new Set(db.sales.filter((s) => !s.isVoided).map((s) => s.queueEntryId).filter(Boolean));

      const billableAppts = db.appointments.filter(
        (a) => a.date === today && ['confirmed', 'in_progress', 'done'].includes(a.status) && !billedApptIds.has(a.id),
      );
      const billableQueue = (db.queueEntries || []).filter(
        (q) => q.businessDate === today && ['waiting', 'called', 'in_progress', 'done'].includes(q.status) && !billedQueueIds.has(q.id),
      );

      const services = db.services.filter((s) => s.isActive);
      const products = db.products.filter((p) => p.isActive !== false);
      const barbers = db.barbers.filter((b) => b.isActive);

      const quantities = (type, items) => items.map((item) =>
        field(`${item.name} (${money(item.pricePiasters)}${type === 'product' ? `، متاح ${item.stock}` : ''})`,
          input(`${type}-${item.id}`, 'number', '', { placeholder: '0' })));

      const picked = (controls, type, items) => items.map((item) => [item.id, controls[`${type}-${item.id}`].value]);
      const totalEl = el('p', { class: 'day-name', role: 'status' });

      const targetSel = select('target', [
        ['', 'عميل حضور مباشر (من غير حجز/طابور)'],
        ...billableAppts.map((a) => [`appt:${a.id}`, `حجز ${time.format12(a.start)} • ${a.customerName}`]),
        ...billableQueue.map((q) => [`queue:${q.id}`, `طابور #${q.dailyNumber} • ${q.customerName}`]),
      ]);

      const paySel = select('payment', Object.entries(shop.PAYMENTS));
      const splitCash = input('splitCash', 'number', '0', { step: '0.5' });
      const splitCard = input('splitCard', 'number', '0', { step: '0.5' });
      const splitWallet = input('splitWallet', 'number', '0', { step: '0.5' });
      const splitBox = el('div', { class: 'toolbar', style: 'flex-basis:100%' },
        field('كاش (ج.م)', splitCash),
        field('فيزا (ج.م)', splitCard),
        field('محفظة (ج.م)', splitWallet));
      splitBox.hidden = true;
      paySel.addEventListener('change', () => { splitBox.hidden = paySel.value !== 'split'; });

      const redeemCheck = el('input', { type: 'checkbox', name: 'redeemLoyalty' });

      const node = form([
        field('حجز أو تذكرة طابور النهارده', targetSel, 'grow'),
        field('الحلاق', select('barber', barbers.map((b) => [b.id, b.name]))),
        field('اسم العميل (اختياري)', input('customerName', 'text')),
        field('موبايل العميل (اختياري)', input('phone', 'tel', '', { dir: 'ltr' })),
        quantities('service', services),
        quantities('product', products),
        field('الخصم (ج.م)', input('discount', 'number', 0, { step: '0.5' })),
        field('إكرامية للحلاق (ج.م)', input('tip', 'number', 0, { step: '0.5' })),
        db.salon?.loyaltyEnabled && el('label', { class: 'check' }, redeemCheck, 'استخدام مكافأة الولاء إن وُجدت'),
        field('الدفع', paySel),
        splitBox,
        totalEl,
      ], 'سجّل الفاتورة', (c) => {
        const tVal = c.target.value;
        const appointmentId = tVal.startsWith('appt:') ? Number(tVal.slice(5)) : null;
        const queueEntryId = tVal.startsWith('queue:') ? Number(tVal.slice(6)) : null;
        const payMode = c.payment.value;
        const payments = payMode === 'split'
          ? [
              { method: 'cash', amountPiasters: validation.egpToPiasters(splitCash.value || '0') },
              { method: 'card', amountPiasters: validation.egpToPiasters(splitCard.value || '0') },
              { method: 'wallet', amountPiasters: validation.egpToPiasters(splitWallet.value || '0') },
            ]
          : null;
        return api.post('/api/admin/sales', {
          appointmentId,
          queueEntryId,
          barberId: Number(c.barber.value),
          customerName: c.customerName.value,
          phone: c.phone.value,
          services: picked(c, 'service', services),
          products: picked(c, 'product', products),
          discountPiasters: validation.egpToPiasters(c.discount.value || '0'),
          redeemLoyalty: redeemCheck.checked,
          tipPiasters: validation.egpToPiasters(c.tip.value || '0'),
          payment: payMode,
          payments,
          idempotencyKey: `sale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        });
      });

      const getSelectedTarget = () => {
        const tVal = node.elements.target.value;
        if (tVal.startsWith('appt:')) return billableAppts.find((a) => a.id === Number(tVal.slice(5)));
        if (tVal.startsWith('queue:')) return billableQueue.find((q) => q.id === Number(tVal.slice(6)));
        return null;
      };

      const updateTotal = () => {
        const c = node.elements;
        const target = getSelectedTarget();
        const subtotalPiasters = [['service', services], ['product', products]].reduce((all, [type, items]) =>
          all + items.reduce((part, item) => {
            const qty = Number(c[`${type}-${item.id}`].value || 0);
            const refSvc = type === 'service' ? target?.services?.find((s) => s.serviceId === item.id) : null;
            const unitPiasters = refSvc && qty === 1
              ? refSvc.pricePiasters
              : (type === 'service' && target && target.serviceId === item.id && qty === 1 ? target.pricePiasters : item.pricePiasters);
            return part + unitPiasters * qty;
          }, 0), 0);
        const disc = validation.egpToPiasters(c.discount.value || '0');
        const tip = validation.egpToPiasters(c.tip.value || '0');
        const net = Math.max(0, subtotalPiasters - (Number.isInteger(disc) ? disc : 0));
        const dep = target && target.depositStatus === 'verified' ? Math.min(net, target.depositRequiredPiasters || 0) : 0;
        const due = Math.max(0, net - dep) + (Number.isInteger(tip) ? tip : 0);
        totalEl.textContent = `الصافي: ${money(net)}${dep ? ` • مدفوع مقدماً ${money(dep)}` : ''}${(Number.isInteger(tip) && tip > 0) ? ` • إكرامية ${money(tip)}` : ''} • المطلوب دفعه: ${money(due)}`;
      };

      node.addEventListener('input', updateTotal);
      targetSel.addEventListener('change', () => {
        const target = getSelectedTarget();
        const svcSet = new Set(target?.serviceIds || (target?.serviceId ? [target.serviceId] : []));
        services.forEach((s) => { node.elements[`service-${s.id}`].value = svcSet.has(s.id) ? '1' : ''; });
        node.elements.customerName.value = target?.customerName || '';
        node.elements.phone.value = target?.phone || '';
        if (target) node.elements.barber.value = String(target.barberId);
        updateTotal();
      });
      updateTotal();

      const salesRows = db.sales.filter((s) => s.date === today).reverse().map((s) =>
        row(money(s.totalPiasters), [
          el('p', {},
            s.lines.map((l) => `${l.name} × ${l.qty}`).join('، '),
            s.isVoided && el('span', { class: 'status status-cancelled', style: 'margin-inline-start:6px' }, `ملغاة: ${s.voidReason}`)),
          el('p', { class: 'meta' },
            `فاتورة #${s.id}، ${shop.PAYMENTS[s.payment] || s.payment}`,
            s.customerName && ` • ${s.customerName}`,
            s.discountPiasters ? ` (خصم ${money(s.discountPiasters)})` : '',
            s.tipPiasters ? ` (+ إكرامية ${money(s.tipPiasters)})` : ''),
        ], [
          el('button', { type: 'button', class: 'btn btn-outline btn-small', onclick: () => printSaleReceipt(db, s) }, 'اطبع'),
          !s.isVoided && el('button', {
            type: 'button',
            class: 'btn btn-danger btn-small',
            onclick: async () => {
              const reason = prompt('اكتب سبب إلغاء الفاتورة:');
              if (!reason || reason.trim().length < 2) return;
              const res = await api.post(`/api/admin/sales/${s.id}/void`, { reason });
              if (res.ok) await refresh();
              else alert(res.message);
            },
          }, 'إلغاء الفاتورة'),
        ].filter(Boolean)),
      );

      return [drawerSection(db, today, '/api/admin'), node, el('h2', { class: 'section' }, 'فواتير النهارده'), list(salesRows, 'مفيش فواتير النهارده لسه.')];
    }

    function stock(db) {
      const editor = (p) => {
        const error = el('p', { class: 'error', role: 'alert' });
        const active = p && el('input', { type: 'checkbox', checked: p.isActive !== false });
        const f = el('form', { class: 'editor', noValidate: true },
          field('المنتج', input('name', 'text', p?.name || '')),
          field('سعر البيع (ج.م)', input('price', 'number', p ? validation.piastersToEgp(p.pricePiasters) : '', { step: '0.5' })),
          field('سعر الشرا (ج.م)', input('cost', 'number', p ? validation.piastersToEgp(p.costPiasters) : '', { step: '0.5' })),
          field('الكمية', input('stock', 'number', p?.stock ?? '')),
          field('تنبيه عند أقل من', input('minStock', 'number', p?.minStock ?? 3)),
          p && el('label', { class: 'check' }, active, 'متاح'),
          el('button', { type: 'submit', class: `btn btn-small${p ? ' btn-outline' : ''}` }, p ? 'احفظ' : 'ضيف منتج'),
          error);

        f.addEventListener('submit', async (event) => {
          event.preventDefault();
          error.textContent = '';
          const c = f.elements;
          const res = await api.post('/api/admin/products', {
            id: p?.id ?? null,
            name: c.name.value,
            pricePiasters: validation.egpToPiasters(c.price.value),
            costPiasters: validation.egpToPiasters(c.cost.value),
            stock: c.stock.value,
            minStock: c.minStock.value,
            isActive: active ? active.checked : true,
          });
          if (res.ok) await refresh();
          else error.textContent = res.message;
        });
        return f;
      };

      const purchaseForm = db.products.length
        ? form([
            field('المنتج', select('productId', db.products.map((p) => [p.id, `${p.name} (الحالي ${p.stock})`]))),
            field('الكمية المشتراة', input('qty', 'number', '1', { min: '1' })),
            field('تكلفة الوحدة (ج.م)', input('unitCost', 'number', '0', { step: '0.5' })),
            field('المورد (اختياري)', input('supplier', 'text')),
            el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'recordExpense', checked: true }), 'سجل التكلفة كمصروف من الدرج'),
          ], 'تسجيل فاتورة شراء للمخزن', (c) => api.post('/api/admin/stock/purchase', {
            productId: Number(c.productId.value),
            qty: Number(c.qty.value),
            unitCostPiasters: validation.egpToPiasters(c.unitCost.value || '0'),
            supplier: c.supplier.value,
            recordExpense: c.recordExpense.checked,
          }))
        : null;

      const adjustForm = db.products.length
        ? form([
            field('المنتج', select('productId', db.products.map((p) => [p.id, p.name]))),
            field('نوع الحركة', select('movementType', [['adjustment', 'جرد / تسوية'], ['damage', 'تالف / هالك']])),
            field('التغيير في الكمية (+/-)', el('input', { name: 'delta', type: 'number', placeholder: '-1 أو 2' })),
            field('السبب', input('note', 'text')),
          ], 'تنفيذ حركة مخزن', (c) => api.post('/api/admin/stock/adjust', {
            productId: Number(c.productId.value),
            movementType: c.movementType.value,
            delta: Number(c.delta.value),
            note: c.note.value,
          }))
        : null;

      const productName = (id) => db.products.find((p) => p.id === id)?.name || `#${id}`;
      const moveRows = [...(db.stockMovements || [])].reverse().slice(0, 30).map((m) =>
        row(`${m.qtyDelta > 0 ? `+${m.qtyDelta}` : m.qtyDelta}`, [
          el('p', {}, el('strong', {}, productName(m.productId)), ' ', el('span', { class: 'status status-neutral' }, shop.MOVEMENT_TYPES[m.movementType] || m.movementType)),
          el('p', { class: 'meta' }, `${m.unitCostPiasters ? `تكلفة ${money(m.unitCostPiasters)} • ` : ''}${m.supplier ? `${m.supplier} • ` : ''}${m.note || ''}`),
        ]),
      );

      const low = db.products.filter((p) => p.isActive !== false && p.stock <= (p.minStock ?? 3)).map((p) => `${p.name} (${p.stock})`);
      return [
        low.length > 0 && el('p', { class: 'notice notice-warn' }, `قرب يخلص: ${low.join('، ')}`),
        db.products.map(editor),
        el('h2', { class: 'section' }, 'منتج جديد'),
        editor(null),
        purchaseForm && el('h2', { class: 'section' }, 'مشتريات المخزن'),
        purchaseForm,
        adjustForm && el('h2', { class: 'section' }, 'جرد أو تسجيل تالف'),
        adjustForm,
        el('h2', { class: 'section' }, 'حركة المخزن الأخيرة'),
        list(moveRows, 'مفيش حركات مخزن مسجلة لسه.'),
      ];
    }

    function expenses(db) {
      const today = booking.currentBusinessDate(db, new Date());
      const drawerCheck = el('input', { type: 'checkbox', name: 'paidFromDrawer', checked: true });
      return [
        form([
          field('التصنيف', select('category', shop.EXPENSE_CATEGORIES.map((c) => [c, c]))),
          field('البند', input('title', 'text')),
          field('المبلغ (ج.م)', input('amount', 'number', '', { step: '0.5' })),
          field('التاريخ', input('date', 'date', today)),
          el('label', { class: 'check' }, drawerCheck, 'خرج من درج الكاشير'),
        ], 'ضيف مصروف', (c) => api.post('/api/admin/expenses', {
          category: c.category.value,
          title: c.title.value,
          amountPiasters: validation.egpToPiasters(c.amount.value),
          date: c.date.value,
          paidFromDrawer: drawerCheck.checked,
        })),
        list(
          [...db.expenses].reverse().slice(0, 50).map((e) =>
            row(money(e.amountPiasters), [
              el('p', {},
                el('strong', {}, e.title),
                ' ',
                el('span', { class: 'status status-neutral' }, e.category || 'عام'),
                e.isVoided && el('span', { class: 'status status-cancelled', style: 'margin-inline-start:6px' }, `ملغي: ${e.voidReason}`)),
              el('p', { class: 'meta' }, `${longDate(e.date)}${e.paidFromDrawer === false ? ' • خارج الدرج' : ' • من الدرج'}`),
            ], !e.isVoided && el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: async () => {
                const reason = prompt('سبب إلغاء المصروف:');
                if (!reason || reason.trim().length < 2) return;
                const res = await api.post(`/api/admin/expenses/${e.id}/void`, { reason });
                if (res.ok) await refresh();
                else alert(res.message);
              },
            }, 'إلغاء')),
          ),
          'مفيش مصروفات متسجلة.',
        ),
      ];
    }

    function payroll(db) {
      const today = booking.currentBusinessDate(db, new Date());
      if (!payrollFrom) payrollFrom = time.addDays(today, -29);
      if (!payrollTo) payrollTo = today;
      if (!selectedStatementBarberId && db.barbers[0]) selectedStatementBarberId = String(db.barbers[0].id);

      const barberSel = select('barberId', db.barbers.map((b) => [b.id, b.name]));
      barberSel.value = selectedStatementBarberId;
      const fromIn = el('input', { type: 'date', value: payrollFrom });
      const toIn = el('input', { type: 'date', value: payrollTo });

      const rerender = () => {
        selectedStatementBarberId = barberSel.value;
        if (fromIn.value && toIn.value && fromIn.value <= toIn.value) {
          payrollFrom = fromIn.value;
          payrollTo = toIn.value;
        }
        const panel = $('#panel-payroll');
        if (panel) panel.replaceChildren(...payroll(getDb()).flat().filter(Boolean));
      };
      barberSel.addEventListener('change', rerender);
      fromIn.addEventListener('change', rerender);
      toIn.addEventListener('change', rerender);

      const stmt = selectedStatementBarberId
        ? shop.barberStatement(db, Number(selectedStatementBarberId), payrollFrom, payrollTo)
        : null;

      const stmtBox = stmt
        ? el('div', { class: 'sheet', style: 'margin-bottom:var(--space-3)' },
            el('h2', {}, `كشف حساب: ${stmt.name} (${shop.PAY_MODELS[stmt.payModel] || stmt.payModel})`),
            el('div', { class: 'toolbar', style: 'margin-bottom:var(--space-3)' },
              field('الحلاق', barberSel),
              field('من', fromIn),
              field('إلى', toIn)),
            definitionList([
              ['عدد الفواتير', String(stmt.salesCount)],
              ['صافي شغل الخدمات', money(stmt.servicesRevenuePiasters)],
              ['صافي مبيعات المنتجات', money(stmt.productsRevenuePiasters)],
              stmt.payModel !== 'chair_rent' && [`عمولة الخدمات (${stmt.commissionPct}%)`, money(stmt.serviceCommissionPiasters)],
              stmt.payModel !== 'chair_rent' && [`عمولة المنتجات (${stmt.productCommissionPct}%)`, money(stmt.productCommissionPiasters)],
              stmt.payModel === 'salary' && ['المرتب الثابت المستحق للفترة', money(stmt.salaryDuePiasters)],
              stmt.payModel === 'chair_rent' && ['إيجار الكرسي المستحق على الحلاق', money(stmt.chairRentDuePiasters)],
              stmt.payModel === 'chair_rent' && ['إيجار الكرسي المحصّل', money(stmt.chairRentPaidPiasters)],
              ['الإكراميات (Tips)', money(stmt.tipsPiasters)],
              ['المكافآت', money(stmt.bonusesPiasters)],
              ['السلف', money(stmt.advancesPiasters)],
              ['الخصومات', money(stmt.deductionsPiasters)],
              ['المنصرف له', money(stmt.payoutsPiasters)],
              ['الصافي (له / عليه)', money(stmt.netPayablePiasters)],
            ].filter(Boolean)))
        : null;

      const ledgerDrawerCheck = el('input', { type: 'checkbox', name: 'paidFromDrawer', checked: true });
      const ledgerForm = form([
        field('الحلاق', select('barberId', db.barbers.map((b) => [b.id, b.name]))),
        field('نوع القيد', select('entryType', Object.entries(shop.LEDGER_TYPES))),
        field('المبلغ (ج.م)', input('amount', 'number', '', { step: '0.5' })),
        field('التاريخ', input('date', 'date', today)),
        field('ملاحظة', input('note', 'text')),
        el('label', { class: 'check' }, ledgerDrawerCheck, 'مؤثر على درج الكاشير'),
      ], 'تسجيل حركة حساب حلاق', (c) => api.post('/api/admin/barber-ledger', {
        barberId: Number(c.barberId.value),
        entryType: c.entryType.value,
        amountPiasters: validation.egpToPiasters(c.amount.value),
        date: c.date.value,
        note: c.note.value,
        paidFromDrawer: ledgerDrawerCheck.checked,
      }));

      const barberName = (id) => db.barbers.find((b) => b.id === id)?.name || '';
      const ledgerRows = [...(db.barberLedger || [])].reverse().slice(0, 40).map((l) =>
        row(money(l.amountPiasters), [
          el('p', {},
            el('strong', {}, barberName(l.barberId)),
            ' ',
            el('span', { class: 'status status-neutral' }, shop.LEDGER_TYPES[l.entryType] || l.entryType),
            l.isVoided && el('span', { class: 'status status-cancelled', style: 'margin-inline-start:6px' }, `ملغي: ${l.voidReason}`)),
          el('p', { class: 'meta' }, `${longDate(l.date)}${l.note ? ` • ${l.note}` : ''}`),
        ], !l.isVoided && el('button', {
          type: 'button',
          class: 'btn btn-danger btn-small',
          onclick: async () => {
            const reason = prompt('سبب إلغاء القيد:');
            if (!reason || reason.trim().length < 2) return;
            const res = await api.post(`/api/admin/barber-ledger/${l.id}/void`, { reason });
            if (res.ok) await refresh();
          },
        }, 'إلغاء')),
      );

      const auditRows = (db.auditLogs || []).slice(0, 40).map((a) =>
        row(a.action, [
          el('p', {}, el('strong', {}, a.actorName), ` (${a.entityType}${a.entityId ? ` #${a.entityId}` : ''})`),
          el('p', { class: 'meta' }, `${a.reason ? `السبب: ${a.reason} • ` : ''}${a.createdAt.slice(0, 16).replace('T', ' ')}`),
        ]));

      return [
        stmtBox,
        el('h2', { class: 'section' }, 'تسجيل سلفة / خصم / مكافأة / صرف / إيجار كرسي'),
        ledgerForm,
        el('h2', { class: 'section' }, 'سجل حسابات الحلاقين'),
        list(ledgerRows, 'مفيش قيود حسابات مسجلة لسه.'),
        el('h2', { class: 'section' }, 'سجل التدقيق المالي والإداري'),
        list(auditRows, 'مفيش تعديلات مسجلة لسه.'),
      ];
    }

    function customers(db) {
      const all = shop.customers(db);
      const q = customerSearch.trim().toLowerCase();
      const filtered = q
        ? all.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q))
        : all;

      const searchInput = el('input', {
        type: 'search',
        placeholder: 'ابحث باسم العميل أو رقم الموبايل...',
        value: customerSearch,
      });
      searchInput.addEventListener('input', () => {
        customerSearch = searchInput.value;
        const box = $('#panel-customers');
        if (box && !box.hidden) {
          const prevPos = searchInput.selectionStart;
          box.replaceChildren(...customers(getDb()).flat().filter(Boolean));
          const nextSearch = box.querySelector('input[type="search"]');
          if (nextSearch) {
            nextSearch.focus();
            nextSearch.setSelectionRange(prevPos, prevPos);
          }
        }
      });

      const repeatCount = all.filter((c) => c.visits >= 2).length;
      const stats = el('div', { class: 'stats-grid' },
        el('div', { class: 'stat-card' }, el('span', {}, 'إجمالي العملاء'), el('strong', {}, String(all.length))),
        el('div', { class: 'stat-card' }, el('span', {}, 'عملاء متكررين (2+ زيارة)'), el('strong', {}, String(repeatCount))),
      );

      const profMap = new Map((db.customerProfiles || []).map((p) => [p.phone, p]));
      const targetV = Number(db.salon?.loyaltyTargetVisits) || 10;
      const rows = filtered.map((c) => {
        const prof = profMap.get(c.phone);
        const waMiss = Salon.ui.waButton('واتساب: وحشتنا', 'miss_you', {
          salonName: db.salon.name,
          customerName: c.name,
          phone: c.phone,
        });
        return row(`${c.visits} زيارة`, [
          el('p', {}, el('strong', {}, c.name),
            db.salon?.loyaltyEnabled && prof && el('span', { class: `status ${prof.loyaltyStamps >= targetV ? 'status-done' : 'status-neutral'}`, style: 'margin-inline-start:6px' }, `ولاء ${prof.loyaltyStamps}/${targetV}`)),
          el('p', { class: 'meta' },
            el('a', { href: `tel:${c.phone}`, dir: 'ltr' }, c.phone),
            ` • إجمالي الصرف: ${money(c.totalSpentPiasters)}`,
            c.last ? ` • آخر زيارة ${longDate(c.last)}` : ''),
          (c.cancelled > 0 || c.noShow > 0) &&
            el('p', { class: 'meta' }, `ملغي: ${c.cancelled} • ماحضرش: ${c.noShow}`),
        ], waMiss);
      });

      return [stats, el('div', { class: 'field' }, searchInput), list(rows, 'مفيش عملاء مطابقين.')];
    }

    function exportReportCsv(r, from, to) {
      const egp = (p) => validation.piastersToEgp(p);
      const lines = [
        ['البند', 'القيمة (ج.م)'],
        ['الفترة من', from],
        ['الفترة إلى', to],
        ['إجمالي الإيراد', egp(r.incomePiasters)],
        ['إيراد الخدمات', egp(r.servicesIncomePiasters)],
        ['إيراد المنتجات', egp(r.productsIncomePiasters)],
        ['الخصومات', egp(r.totalDiscountsPiasters)],
        ['إجمالي الإكراميات', egp(r.totalTipsPiasters || 0)],
        ['تكلفة المنتجات', egp(r.goodsPiasters)],
        ['المصروفات', egp(r.spentPiasters)],
        ['صافي الربح', egp(r.profitPiasters)],
        ['نسبة الغياب (%)', r.noShowRatePct ?? 0],
        ['العملاء الراجعين (%)', r.returningCustomers?.returningRatePct ?? 0],
        ...r.barbers.map((b) => [`شغل ${b.name}`, egp(b.totalPiasters)]),
        ...(r.topServices || []).map((s) => [`خدمة ${s.name} (${s.count})`, egp(s.revenuePiasters)]),
      ];
      const csv = '\uFEFF' + lines.map((rowData) => rowData.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `salon-report-${from}-to-${to}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function reports(db) {
      const today = time.toDateKey(new Date());
      if (!reportFrom) reportFrom = time.addDays(today, -29);
      if (!reportTo) reportTo = today;

      const r = shop.report(db, reportFrom, reportTo);

      const preset = (label, days) => el('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(reportFrom === time.addDays(today, -days) && reportTo === today),
        onclick: () => {
          reportFrom = time.addDays(today, -days);
          reportTo = today;
          const panel = $('#panel-reports');
          if (panel) panel.replaceChildren(...reports(getDb()).flat().filter(Boolean));
        },
      }, label);

      const fromInput = el('input', { type: 'date', value: reportFrom });
      const toInput = el('input', { type: 'date', value: reportTo });
      const applyRange = () => {
        if (fromInput.value && toInput.value && fromInput.value <= toInput.value) {
          reportFrom = fromInput.value;
          reportTo = toInput.value;
          const panel = $('#panel-reports');
          if (panel) panel.replaceChildren(...reports(getDb()).flat().filter(Boolean));
        }
      };
      fromInput.addEventListener('change', applyRange);
      toInput.addEventListener('change', applyRange);

      const controls = el('div', { class: 'sheet' },
        el('div', { class: 'nudge', style: 'margin-bottom: var(--space-3)' },
          preset('النهارده', 0),
          preset('آخر 7 أيام', 6),
          preset('آخر 30 يوم', 29)),
        el('div', { class: 'toolbar' },
          field('من تاريخ', fromInput),
          field('إلى تاريخ', toInput)),
        el('div', { class: 'actions' },
          el('button', { type: 'button', class: 'btn btn-outline btn-small', onclick: () => exportReportCsv(r, reportFrom, reportTo) }, 'تصدير CSV'),
          el('button', { type: 'button', class: 'btn btn-outline btn-small', onclick: () => print() }, 'اطبع التقرير')),
      );

      const cards = el('div', { class: 'stats-grid' },
        el('div', { class: 'stat-card' }, el('span', {}, 'إجمالي الإيراد'), el('strong', {}, money(r.incomePiasters))),
        el('div', { class: 'stat-card' }, el('span', {}, 'تكلفة المنتجات'), el('strong', {}, money(r.goodsPiasters))),
        el('div', { class: 'stat-card' }, el('span', {}, 'المصروفات'), el('strong', {}, money(r.spentPiasters))),
        el('div', { class: 'stat-card' }, el('span', {}, 'صافي الربح'), el('strong', { style: `color: var(${r.profitPiasters >= 0 ? '--green' : '--red'})` }, money(r.profitPiasters))),
      );

      const details = el('div', { class: 'sheet' },
        el('h2', {}, 'تفاصيل الإيراد والحجوزات'),
        definitionList([
          ['إيراد الخدمات', money(r.servicesIncomePiasters)],
          ['إيراد المنتجات', money(r.productsIncomePiasters)],
          ['الخصومات الممنوحة', money(r.totalDiscountsPiasters)],
          ['إجمالي إكراميات الحلاقين', money(r.totalTipsPiasters || 0)],
          ['كاش', money(r.byPayment.cash)],
          ['فيزا', money(r.byPayment.card)],
          ['محفظة', money(r.byPayment.wallet)],
          ['حجوزات منفذة بدون فاتورة كاشير', money(r.byPayment.unbilled)],
          ['حجوزات مؤكدة / تمت / ملغاة / ماحضرش', `${r.appointmentsStats.confirmed} / ${r.appointmentsStats.done} / ${r.appointmentsStats.cancelled} / ${r.appointmentsStats.noShow}`],
          ['الطابور (تم / غياب / ملغي)', `${r.queueStats?.done || 0} / ${r.queueStats?.noShow || 0} / ${r.queueStats?.cancelled || 0}`],
          ['نسبة الغياب', `${r.noShowRatePct ?? 0}%`],
          ['العملاء الراجعين', `${r.returningCustomers?.returningCustomersCount || 0} من ${r.returningCustomers?.rangeCustomersCount || 0} (${r.returningCustomers?.returningRatePct || 0}%)`],
        ]));

      const topServicesSheet = el('div', { class: 'sheet' },
        el('h2', {}, 'أكتر الخدمات طلباً'),
        (r.topServices || []).length
          ? definitionList(r.topServices.map((s) => [s.name, `${s.count} مرة • ${money(s.revenuePiasters)}`]))
          : el('p', { class: 'empty' }, 'مفيش خدمات مسجلة في الفترة دي.'));

      const peakHoursSheet = el('div', { class: 'sheet' },
        el('h2', {}, 'أكتر ساعات زحمة'),
        (r.peakHours || []).length
          ? definitionList(r.peakHours.slice(0, 8).map((h) => [h.label, `${h.count} عميل`]))
          : el('p', { class: 'empty' }, 'مفيش بيانات ساعات في الفترة دي.'));

      const barbersSheet = el('div', { class: 'sheet' },
        el('h2', {}, 'أداء ومستحقات الحلاقين'),
        definitionList(r.barbers.map((b) => [b.name, `${money(b.totalPiasters)} (${b.doneCount} حجز، ${b.salesCount} فاتورة، صافي مستحق ${money(b.netPayablePiasters || 0)})`])));

      return [controls, cards, details, topServicesSheet, peakHoursSheet, barbersSheet];
    }

    return function renderShopPanels() {
      const db = getDb();
      if (!db) return;
      for (const [name, view] of Object.entries({ cashier, stock, expenses, payroll, customers, reports })) {
        const panel = $(`#panel-${name}`);
        if (panel && !panel.hidden) {
          panel.replaceChildren(...view(db).flat().filter(Boolean));
        }
      }
    };
  };
})(globalThis.Salon);
