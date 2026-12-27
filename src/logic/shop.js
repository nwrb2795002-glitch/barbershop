(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.time) require('./time.js');
    if (!Salon.validation) require('./validation.js');
  }

  const { validation, time } = Salon;
  const { fail } = validation;

  const PAYMENTS = { cash: 'كاش', card: 'فيزا', wallet: 'محفظة', split: 'دفع مقسّم' };
  const SINGLE_PAYMENTS = { cash: 'كاش', card: 'فيزا', wallet: 'محفظة' };
  const EXPENSE_CATEGORIES = ['عام', 'خامات ومستلزمات', 'كهرباء ومياه', 'إيجار', 'صيانة', 'رواتب'];
  const LEDGER_TYPES = {
    advance: 'سلفة',
    deduction: 'خصم',
    bonus: 'مكافأة',
    payout: 'صرف مستحقات',
    chair_rent: 'تحصيل إيجار كرسي',
  };
  const MOVEMENT_TYPES = {
    purchase: 'شراء مخزن',
    sale: 'بيع فاتورة',
    sale_void: 'مرتجع إلغاء فاتورة',
    adjustment: 'جرد وتعديل',
    damage: 'تالف / هالك',
  };
  const PAY_MODELS = {
    commission: 'نسبة من الشغل',
    salary: 'مرتب ثابت (+ نسبة إن وجدت)',
    chair_rent: 'إيجار كرسي',
  };

  const nextId = (rows) => rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
  const number = (value) => validation.parseNumber(value);
  const isCount = (value) => Number.isInteger(value) && value >= 0;

  function saveProduct(db, { id = null, name, pricePiasters, costPiasters, stock, minStock = 3, isActive = true }) {
    const clean = validation.cleanName(name);
    if (clean.length < 2 || clean.length > 40) return fail('ITEM_NAME');
    if (db.products.some((p) => p.id !== id && p.name === clean)) return fail('DUPLICATE');
    const values = {
      name: clean,
      pricePiasters: validation.parsePiasters(pricePiasters),
      costPiasters: validation.parsePiasters(costPiasters),
      stock: number(stock),
      minStock: minStock === '' || minStock === undefined ? 3 : number(minStock),
      isActive: Boolean(isActive),
    };
    if (
      !validation.isValidPiasters(values.pricePiasters) ||
      !validation.isValidPiasters(values.costPiasters) ||
      !isCount(values.stock) ||
      !isCount(values.minStock)
    ) {
      return fail('NUMBER');
    }
    const existing = db.products.find((p) => p.id === id);
    if (existing) Object.assign(existing, values);
    else db.products.push({ id: nextId(db.products), ...values });
    return { ok: true };
  }

  function recordStockMovement(db, {
    productId,
    movementType,
    qtyDelta,
    unitCostPiasters = 0,
    supplier = '',
    note = '',
    refType = '',
    refId = null,
    idempotencyKey = null,
    actorId = null,
  }, now) {
    if (!Array.isArray(db.stockMovements)) db.stockMovements = [];
    if (idempotencyKey) {
      const existing = db.stockMovements.find((m) => m.idempotencyKey === idempotencyKey);
      if (existing) return { ok: true, movement: existing, deduplicated: true };
    }
    const product = db.products.find((p) => p.id === Number(productId));
    if (!product) return fail('NOT_FOUND');
    if (!Object.hasOwn(MOVEMENT_TYPES, movementType)) return fail('STOCK_MOVEMENT_INVALID');
    const delta = Number(qtyDelta);
    if (!Number.isInteger(delta) || delta === 0) return fail('STOCK_MOVEMENT_INVALID');
    if (product.stock + delta < 0) return fail('STOCK');

    const unitCost = validation.parsePiasters(unitCostPiasters || 0);
    if (!validation.isValidPiasters(unitCost, 0, 100000000)) return fail('NUMBER');

    product.stock += delta;
    if (movementType === 'purchase' && delta > 0 && unitCost > 0) {
      product.costPiasters = unitCost;
    }

    const movement = {
      id: nextId(db.stockMovements),
      productId: product.id,
      movementType,
      qtyDelta: delta,
      unitCostPiasters: unitCost,
      totalCostPiasters: Math.abs(delta) * unitCost,
      supplier: String(supplier || '').trim().slice(0, 60),
      note: String(note || '').trim().slice(0, 200),
      refType,
      refId,
      idempotencyKey: idempotencyKey || null,
      createdBy: actorId ?? null,
      createdAt: (now || new Date()).toISOString(),
    };
    db.stockMovements.push(movement);
    return { ok: true, movement, product };
  }

  function addStockPurchase(db, { productId, qty, unitCostPiasters, supplier = '', note = '', recordExpense = false, idempotencyKey = null, actorId = null }, now) {
    const q = number(qty);
    const unitCost = validation.parsePiasters(unitCostPiasters);
    if (!Number.isInteger(q) || q <= 0 || !validation.isValidPiasters(unitCost, 0, 100000000)) {
      return fail('STOCK_MOVEMENT_INVALID');
    }
    const res = recordStockMovement(db, {
      productId,
      movementType: 'purchase',
      qtyDelta: q,
      unitCostPiasters: unitCost,
      supplier,
      note,
      idempotencyKey,
      actorId,
    }, now);
    if (!res.ok) return res;

    if (!res.deduplicated && recordExpense && unitCost * q > 0) {
      const product = db.products.find((p) => p.id === Number(productId));
      addExpense(db, {
        title: `شراء ${product?.name || 'منتج'} × ${q}${supplier ? ` (${supplier})` : ''}`,
        category: 'خامات ومستلزمات',
        amountPiasters: unitCost * q,
        date: Salon.booking ? Salon.booking.currentBusinessDate(db, now) : time.toDateKey(now),
        paidFromDrawer: true,
        actorId,
      }, now);
    }
    return res;
  }

  function adjustStock(db, { productId, delta, movementType = 'adjustment', note = '', idempotencyKey = null, actorId = null }, now) {
    if (!['adjustment', 'damage'].includes(movementType)) return fail('STOCK_MOVEMENT_INVALID');
    const cleanDelta = Number(delta);
    if (!Number.isInteger(cleanDelta) || cleanDelta === 0) return fail('STOCK_MOVEMENT_INVALID');
    if (movementType === 'damage' && cleanDelta > 0) return fail('STOCK_MOVEMENT_INVALID');
    const product = db.products.find((p) => p.id === Number(productId));
    return recordStockMovement(db, {
      productId,
      movementType,
      qtyDelta: cleanDelta,
      unitCostPiasters: product?.costPiasters || 0,
      note,
      idempotencyKey,
      actorId,
    }, now);
  }

  function parseQty(raw) {
    if (raw === '' || raw === null || raw === undefined) return 0;
    const n = number(raw);
    if (!Number.isInteger(n) || n < 0) return NaN;
    return n;
  }

  function createSale(db, {
    appointmentId = null,
    queueEntryId = null,
    barberId,
    customerName = '',
    phone = '',
    services = [],
    products = [],
    discountPiasters = 0,
    loyaltyDiscountPiasters = 0,
    redeemLoyalty = false,
    tipPiasters = 0,
    payment,
    payments = null,
    idempotencyKey = null,
    actorId = null,
  }, now) {
    if (idempotencyKey) {
      const existing = db.sales.find((s) => s.idempotencyKey === idempotencyKey);
      if (existing) return { ok: true, sale: existing, deduplicated: true };
    }

    if (!Object.hasOwn(PAYMENTS, payment)) return fail('PAYMENT');
    if (appointmentId && queueEntryId) return fail('CANNOT_BILL');

    let booked = null;
    if (appointmentId) {
      booked = db.appointments.find((a) => a.id === Number(appointmentId));
      if (!booked) return fail('NOT_FOUND');
      if (db.sales.some((s) => !s.isVoided && s.appointmentId === booked.id)) return fail('ALREADY_BILLED');
      if (!['confirmed', 'in_progress', 'done'].includes(booked.status)) return fail('CANNOT_BILL');
    }

    let queued = null;
    if (queueEntryId) {
      queued = (db.queueEntries || []).find((q) => q.id === Number(queueEntryId));
      if (!queued) return fail('QUEUE_NOT_FOUND');
      if (db.sales.some((s) => !s.isVoided && s.queueEntryId === queued.id)) return fail('ALREADY_BILLED');
      if (!['waiting', 'called', 'in_progress', 'done'].includes(queued.status)) return fail('CANNOT_BILL');
    }

    const resolvedBarberId = Number(barberId || booked?.barberId || queued?.barberId);
    const barber = db.barbers.find((b) => b.id === resolvedBarberId);
    if (!barber) return fail('BARBER');

    // One-click billing: if caller passes empty services for a booking/queue entry, auto-populate them
    let pickedServices = Array.isArray(services) ? services : [];
    const targetRef = booked || queued;
    if (!pickedServices.length && targetRef) {
      if (Array.isArray(targetRef.services) && targetRef.services.length) {
        pickedServices = targetRef.services.map((s) => [s.serviceId, 1, s.pricePiasters]);
      } else if (targetRef.serviceId) {
        pickedServices = [[targetRef.serviceId, 1, targetRef.pricePiasters]];
      }
    }

    const lines = [];
    for (const row of pickedServices) {
      const id = Number(row[0]);
      const qty = parseQty(row[1]);
      const explicitPrice = row[2];
      if (Number.isNaN(qty)) return fail('NUMBER');
      if (qty === 0) continue;
      const item = db.services.find((s) => s.id === id);
      if (!item) return fail('NUMBER');

      let unitPricePiasters = item.pricePiasters;
      if (explicitPrice !== undefined && Number.isInteger(explicitPrice)) {
        unitPricePiasters = explicitPrice;
      } else if (targetRef && qty === 1) {
        const refSvc = targetRef.services?.find((s) => s.serviceId === item.id);
        if (refSvc) {
          unitPricePiasters = refSvc.pricePiasters;
        } else if (booked && booked.serviceId === item.id) {
          unitPricePiasters = booked.pricePiasters;
        }
      }
      lines.push({
        type: 'service',
        id: item.id,
        name: item.name,
        qty,
        pricePiasters: unitPricePiasters,
        costPiasters: 0,
      });
    }

    // If booking came from a custom request price that differs from base service price, match booked.pricePiasters
    if (booked && booked.source === 'request' && lines.length === 1 && lines[0].type === 'service' && lines[0].qty === 1) {
      lines[0].pricePiasters = booked.pricePiasters;
    }

    for (const [rawId, rawQty] of (Array.isArray(products) ? products : [])) {
      const id = Number(rawId);
      const qty = parseQty(rawQty);
      if (Number.isNaN(qty)) return fail('NUMBER');
      if (qty === 0) continue;
      const item = db.products.find((p) => p.id === id);
      if (!item) return fail('NUMBER');
      if (item.stock < qty) return fail('STOCK');
      lines.push({
        type: 'product',
        id: item.id,
        name: item.name,
        qty,
        pricePiasters: item.pricePiasters,
        costPiasters: item.costPiasters || 0,
      });
    }

    if (!lines.length) return fail('EMPTY_SALE');
    const subtotalPiasters = sum(lines, (l) => l.pricePiasters * l.qty);
    const off = discountPiasters === '' || discountPiasters === null || discountPiasters === undefined
      ? 0
      : validation.parsePiasters(discountPiasters);
    if (!Number.isInteger(off) || off < 0 || off > subtotalPiasters) return fail('DISCOUNT');

    let loyaltyOff = loyaltyDiscountPiasters === '' || loyaltyDiscountPiasters === null || loyaltyDiscountPiasters === undefined
      ? 0
      : validation.parsePiasters(loyaltyDiscountPiasters);
    if (!Number.isInteger(loyaltyOff) || loyaltyOff < 0 || off + loyaltyOff > subtotalPiasters) return fail('DISCOUNT');

    const tip = tipPiasters === '' || tipPiasters === null || tipPiasters === undefined
      ? 0
      : validation.parsePiasters(tipPiasters);
    if (!validation.isValidPiasters(tip, 0, 10000000)) return fail('TIP_INVALID');

    const mobile = validation.normalizePhone(phone || targetRef?.phone || '');
    if (mobile && !validation.isValidPhone(mobile)) return fail('PHONE');
    const cleanCustomer = validation.cleanName(customerName || targetRef?.customerName || '');

    // Loyalty calculation if requested or configured
    const serviceGross = sum(lines.filter((l) => l.type === 'service'), (l) => l.pricePiasters * l.qty);
    let loyaltyAwarded = false;
    if (redeemLoyalty && db.salon?.loyaltyEnabled && mobile && serviceGross > 0 && loyaltyOff === 0) {
      const prof = (db.customerProfiles || []).find((p) => p.phone === mobile);
      const targetVisits = Number(db.salon.loyaltyTargetVisits) || 10;
      if (prof && prof.loyaltyStamps >= targetVisits) {
        const rewardType = db.salon.loyaltyRewardType || 'free_cheapest_service';
        const rewardVal = Number(db.salon.loyaltyRewardValue) || 0;
        let calc = 0;
        const serviceLines = lines.filter((l) => l.type === 'service');
        if (rewardType === 'percent_off') {
          calc = Math.round((serviceGross * Math.min(100, rewardVal)) / 100);
        } else if (rewardType === 'fixed_off') {
          calc = Math.min(serviceGross, rewardVal);
        } else {
          calc = serviceLines.reduce((min, l) => Math.min(min, l.pricePiasters), Infinity);
          if (!Number.isFinite(calc)) calc = 0;
        }
        loyaltyOff = Math.min(Math.max(0, subtotalPiasters - off), calc);
        prof.loyaltyStamps -= targetVisits;
        prof.updatedAt = now.toISOString();
      }
    }

    const totalPiasters = Math.max(0, subtotalPiasters - off - loyaltyOff);
    const depositAppliedPiasters = booked && booked.depositStatus === 'verified'
      ? Math.min(totalPiasters, booked.depositRequiredPiasters || 0)
      : 0;
    const dueNowPiasters = Math.max(0, totalPiasters - depositAppliedPiasters) + tip;

    let splitPayments = [];
    if (payment === 'split') {
      if (!Array.isArray(payments) || !payments.length) return fail('SPLIT_MISMATCH');
      for (const p of payments) {
        const m = p?.method;
        const amt = validation.parsePiasters(p?.amountPiasters);
        if (!Object.hasOwn(SINGLE_PAYMENTS, m) || !validation.isValidPiasters(amt, 0, 100000000)) {
          return fail('PAYMENT');
        }
        if (amt > 0) {
          splitPayments.push({
            method: m,
            amountPiasters: amt,
            reference: String(p.reference || '').trim().slice(0, 60),
          });
        }
      }
      const paidSum = sum(splitPayments, (p) => p.amountPiasters);
      if (paidSum !== dueNowPiasters) return fail('SPLIT_MISMATCH');
    } else if (dueNowPiasters > 0) {
      splitPayments = [{ method: payment, amountPiasters: dueNowPiasters, reference: '' }];
    }

    const saleId = nextId(db.sales);
    const businessDate = Salon.booking ? Salon.booking.currentBusinessDate(db, now) : time.toDateKey(now);

    for (const line of lines.filter((l) => l.type === 'product')) {
      recordStockMovement(db, {
        productId: line.id,
        movementType: 'sale',
        qtyDelta: -line.qty,
        unitCostPiasters: line.costPiasters,
        refType: 'sale',
        refId: saleId,
        actorId,
      }, now);
    }

    if (booked) {
      booked.status = 'done';
      if (!booked.completedAt) booked.completedAt = now.toISOString();
    }
    if (queued) {
      queued.status = 'done';
      if (!queued.completedAt) queued.completedAt = now.toISOString();
    }

    // Award 1 loyalty stamp on service sale when enabled and not already redeemed in this sale
    if (db.salon?.loyaltyEnabled && mobile && serviceGross > 0 && loyaltyOff === 0) {
      if (!Array.isArray(db.customerProfiles)) db.customerProfiles = [];
      let prof = db.customerProfiles.find((p) => p.phone === mobile);
      if (!prof) {
        prof = {
          phone: mobile,
          name: cleanCustomer || '',
          userId: targetRef?.customerUserId ?? null,
          noShowCount: 0,
          lateCancelCount: 0,
          loyaltyStamps: 0,
          notes: '',
          updatedAt: now.toISOString(),
        };
        db.customerProfiles.push(prof);
      }
      prof.loyaltyStamps = (prof.loyaltyStamps || 0) + 1;
      prof.updatedAt = now.toISOString();
      loyaltyAwarded = true;
    }

    const sale = {
      id: saleId,
      date: businessDate,
      appointmentId: booked ? booked.id : null,
      queueEntryId: queued ? queued.id : null,
      barberId: barber.id,
      customerUserId: targetRef?.customerUserId ?? null,
      customerName: cleanCustomer,
      phone: mobile,
      lines,
      payments: splitPayments,
      subtotalPiasters,
      discountPiasters: off,
      loyaltyDiscountPiasters: loyaltyOff,
      depositAppliedPiasters,
      totalPiasters,
      tipPiasters: tip,
      payment,
      idempotencyKey: idempotencyKey || null,
      createdBy: actorId ?? null,
      createdAt: now.toISOString(),
      isVoided: false,
      voidReason: '',
      voidedBy: null,
      voidedAt: '',
    };
    db.sales.push(sale);
    return { ok: true, sale };
  }

  function voidSale(db, id, { reason = '', actorId = null } = {}, now = new Date()) {
    const cleanReason = String(reason || '').trim().slice(0, 200);
    if (cleanReason.length < 2) return fail('VOID_REASON');
    const sale = db.sales.find((s) => s.id === Number(id));
    if (!sale) return fail('NOT_FOUND');
    if (sale.isVoided) return fail('ALREADY_VOIDED');

    for (const line of sale.lines.filter((l) => l.type === 'product')) {
      recordStockMovement(db, {
        productId: line.id,
        movementType: 'sale_void',
        qtyDelta: line.qty,
        unitCostPiasters: line.costPiasters,
        note: `إلغاء فاتورة #${sale.id}: ${cleanReason}`,
        refType: 'sale_void',
        refId: sale.id,
        actorId,
      }, now);
    }

    if (sale.appointmentId) {
      const booked = db.appointments.find((a) => a.id === sale.appointmentId);
      if (booked) booked.status = 'confirmed';
    }
    if (sale.queueEntryId) {
      const queued = (db.queueEntries || []).find((q) => q.id === sale.queueEntryId);
      if (queued) queued.status = 'in_progress';
    }

    if (sale.phone && db.salon?.loyaltyEnabled) {
      const prof = (db.customerProfiles || []).find((p) => p.phone === sale.phone);
      const targetVisits = Number(db.salon.loyaltyTargetVisits) || 10;
      const hadService = sale.lines.some((l) => l.type === 'service');
      if (prof && hadService) {
        if (sale.loyaltyDiscountPiasters > 0) {
          prof.loyaltyStamps = (prof.loyaltyStamps || 0) + targetVisits;
        } else if (prof.loyaltyStamps > 0) {
          prof.loyaltyStamps -= 1;
        }
        prof.updatedAt = now.toISOString();
      }
    }

    sale.isVoided = true;
    sale.voidReason = cleanReason;
    sale.voidedBy = actorId ?? null;
    sale.voidedAt = now.toISOString();
    return { ok: true, sale };
  }

  function addExpense(db, { title, category = 'عام', amountPiasters, date, paidFromDrawer = true, idempotencyKey = null, actorId = null }, now) {
    if (idempotencyKey) {
      const existing = db.expenses.find((e) => e.idempotencyKey === idempotencyKey);
      if (existing) return { ok: true, expense: existing, deduplicated: true };
    }
    const clean = validation.cleanName(title);
    const value = validation.parsePiasters(amountPiasters);
    if (clean.length < 2 || !validation.isValidPiasters(value, 1, 100000000)) return fail('EXPENSE');
    const day = date && time.isValidDateKey(date) ? date : (Salon.booking ? Salon.booking.currentBusinessDate(db, now) : time.toDateKey(now));
    const cat = EXPENSE_CATEGORIES.includes(category) ? category : 'عام';
    const expense = {
      id: nextId(db.expenses),
      date: day,
      category: cat,
      title: clean,
      amountPiasters: value,
      paidFromDrawer: Boolean(paidFromDrawer),
      idempotencyKey: idempotencyKey || null,
      createdBy: actorId ?? null,
      createdAt: (now || new Date()).toISOString(),
      isVoided: false,
      voidReason: '',
      voidedBy: null,
      voidedAt: '',
    };
    db.expenses.push(expense);
    return { ok: true, expense };
  }

  function voidExpense(db, id, { reason = '', actorId = null } = {}, now = new Date()) {
    const cleanReason = String(reason || '').trim().slice(0, 200);
    if (cleanReason.length < 2) return fail('VOID_REASON');
    const expense = db.expenses.find((e) => e.id === Number(id));
    if (!expense) return fail('NOT_FOUND');
    if (expense.isVoided) return fail('ALREADY_VOIDED');
    expense.isVoided = true;
    expense.voidReason = cleanReason;
    expense.voidedBy = actorId ?? null;
    expense.voidedAt = now.toISOString();
    return { ok: true, expense };
  }

  function addBarberLedgerEntry(db, { barberId, entryType, amountPiasters, date, paidFromDrawer = true, note = '', idempotencyKey = null, actorId = null }, now) {
    if (!Array.isArray(db.barberLedger)) db.barberLedger = [];
    if (idempotencyKey) {
      const existing = db.barberLedger.find((l) => l.idempotencyKey === idempotencyKey);
      if (existing) return { ok: true, entry: existing, deduplicated: true };
    }
    const barber = db.barbers.find((b) => b.id === Number(barberId));
    if (!barber) return fail('BARBER');
    if (!Object.hasOwn(LEDGER_TYPES, entryType)) return fail('LEDGER_INVALID');
    const amount = validation.parsePiasters(amountPiasters);
    if (!validation.isValidPiasters(amount, 1, 100000000)) return fail('LEDGER_INVALID');
    const day = date && time.isValidDateKey(date) ? date : (Salon.booking ? Salon.booking.currentBusinessDate(db, now) : time.toDateKey(now));

    const entry = {
      id: nextId(db.barberLedger),
      barberId: barber.id,
      date: day,
      entryType,
      amountPiasters: amount,
      paidFromDrawer: Boolean(paidFromDrawer),
      note: String(note || '').trim().slice(0, 200),
      idempotencyKey: idempotencyKey || null,
      createdBy: actorId ?? null,
      createdAt: (now || new Date()).toISOString(),
      isVoided: false,
      voidReason: '',
      voidedBy: null,
      voidedAt: '',
    };
    db.barberLedger.push(entry);
    return { ok: true, entry };
  }

  function voidBarberLedgerEntry(db, id, { reason = '', actorId = null } = {}, now = new Date()) {
    const cleanReason = String(reason || '').trim().slice(0, 200);
    if (cleanReason.length < 2) return fail('VOID_REASON');
    const entry = (db.barberLedger || []).find((l) => l.id === Number(id));
    if (!entry) return fail('NOT_FOUND');
    if (entry.isVoided) return fail('ALREADY_VOIDED');
    entry.isVoided = true;
    entry.voidReason = cleanReason;
    entry.voidedBy = actorId ?? null;
    entry.voidedAt = now.toISOString();
    return { ok: true, entry };
  }

  function barberStatement(db, barberId, from, to) {
    const barber = db.barbers.find((b) => b.id === Number(barberId));
    if (!barber) return null;
    const inRange = (row) => !row.isVoided && row.barberId === barber.id && row.date >= from && row.date <= to;
    const sales = db.sales.filter(inRange);
    const ledger = (db.barberLedger || []).filter(inRange);

    const servicesRevenuePiasters = sum(sales, (s) => {
      const svcGross = sum(s.lines.filter((l) => l.type === 'service'), (l) => l.pricePiasters * l.qty);
      const totalGross = s.subtotalPiasters || sum(s.lines, (l) => l.pricePiasters * l.qty);
      if (totalGross <= 0) return 0;
      const netRatio = s.totalPiasters / totalGross;
      return Math.round(svcGross * netRatio);
    });
    const productsRevenuePiasters = sum(sales, (s) => {
      const prodGross = sum(s.lines.filter((l) => l.type === 'product'), (l) => l.pricePiasters * l.qty);
      const totalGross = s.subtotalPiasters || sum(s.lines, (l) => l.pricePiasters * l.qty);
      if (totalGross <= 0) return 0;
      const netRatio = s.totalPiasters / totalGross;
      return Math.round(prodGross * netRatio);
    });
    const tipsPiasters = sum(sales, (s) => s.tipPiasters || 0);

    const payModel = barber.payModel || 'commission';
    const commPct = barber.commissionPct ?? 50;
    const prodCommPct = barber.productCommissionPct ?? 0;
    const daysCount = Math.max(1, time.dayNumber(to) - time.dayNumber(from) + 1);

    let serviceCommissionPiasters = 0;
    let productCommissionPiasters = 0;
    let salaryDuePiasters = 0;
    let chairRentDuePiasters = 0;

    if (payModel === 'commission') {
      serviceCommissionPiasters = Math.round((servicesRevenuePiasters * commPct) / 100);
      productCommissionPiasters = Math.round((productsRevenuePiasters * prodCommPct) / 100);
    } else if (payModel === 'salary') {
      // Fixed monthly salary prorated over 30 days, plus optional commission %
      salaryDuePiasters = Math.round(((barber.fixedSalaryPiasters || 0) * daysCount) / 30);
      serviceCommissionPiasters = Math.round((servicesRevenuePiasters * commPct) / 100);
      productCommissionPiasters = Math.round((productsRevenuePiasters * prodCommPct) / 100);
    } else if (payModel === 'chair_rent') {
      const period = barber.chairRentPeriod || 'daily';
      const rent = barber.chairRentPiasters || 0;
      const mult = period === 'daily' ? daysCount : period === 'weekly' ? daysCount / 7 : daysCount / 30;
      chairRentDuePiasters = Math.round(rent * mult);
    }

    const advancesPiasters = sum(ledger.filter((l) => l.entryType === 'advance'), (l) => l.amountPiasters);
    const deductionsPiasters = sum(ledger.filter((l) => l.entryType === 'deduction'), (l) => l.amountPiasters);
    const bonusesPiasters = sum(ledger.filter((l) => l.entryType === 'bonus'), (l) => l.amountPiasters);
    const payoutsPiasters = sum(ledger.filter((l) => l.entryType === 'payout'), (l) => l.amountPiasters);
    const chairRentPaidPiasters = sum(ledger.filter((l) => l.entryType === 'chair_rent'), (l) => l.amountPiasters);

    let netPayablePiasters;
    if (payModel === 'chair_rent') {
      // Under chair_rent: barber owes chairRentDuePiasters to shop; chairRentPaidPiasters reduces what they owe.
      netPayablePiasters = tipsPiasters + bonusesPiasters - deductionsPiasters - advancesPiasters - payoutsPiasters - (chairRentDuePiasters - chairRentPaidPiasters);
    } else {
      netPayablePiasters =
        serviceCommissionPiasters +
        productCommissionPiasters +
        salaryDuePiasters +
        tipsPiasters +
        bonusesPiasters -
        advancesPiasters -
        deductionsPiasters -
        payoutsPiasters;
    }

    return {
      barberId: barber.id,
      name: barber.name,
      payModel,
      commissionPct: commPct,
      productCommissionPct: prodCommPct,
      fixedSalaryPiasters: barber.fixedSalaryPiasters || 0,
      chairRentPiasters: barber.chairRentPiasters || 0,
      chairRentPeriod: barber.chairRentPeriod || 'daily',
      salesCount: sales.length,
      servicesRevenuePiasters,
      productsRevenuePiasters,
      serviceCommissionPiasters,
      productCommissionPiasters,
      salaryDuePiasters,
      chairRentDuePiasters,
      chairRentPaidPiasters,
      tipsPiasters,
      advancesPiasters,
      deductionsPiasters,
      bonusesPiasters,
      payoutsPiasters,
      netPayablePiasters,
      ledgerEntries: ledger,
    };
  }

  function computeDrawerSummary(db, businessDate) {
    const activeSales = db.sales.filter((s) => !s.isVoided && s.date === businessDate);
    let cashSalesPiasters = 0;
    let cardSalesPiasters = 0;
    let walletSalesPiasters = 0;

    for (const s of activeSales) {
      if (Array.isArray(s.payments) && s.payments.length) {
        for (const p of s.payments) {
          if (p.method === 'cash') cashSalesPiasters += p.amountPiasters;
          else if (p.method === 'card') cardSalesPiasters += p.amountPiasters;
          else if (p.method === 'wallet') walletSalesPiasters += p.amountPiasters;
        }
      } else {
        if (s.payment === 'cash') cashSalesPiasters += s.totalPiasters + (s.tipPiasters || 0);
        else if (s.payment === 'card') cardSalesPiasters += s.totalPiasters + (s.tipPiasters || 0);
        else if (s.payment === 'wallet') walletSalesPiasters += s.totalPiasters + (s.tipPiasters || 0);
      }
    }

    const cashExpensesPiasters = sum(
      db.expenses.filter((e) => !e.isVoided && e.date === businessDate && e.paidFromDrawer !== false),
      (e) => e.amountPiasters,
    );

    const activeLedger = (db.barberLedger || []).filter((l) => !l.isVoided && l.date === businessDate && l.paidFromDrawer !== false);
    const ledgerOutPiasters = sum(
      activeLedger.filter((l) => l.entryType === 'advance' || l.entryType === 'payout'),
      (l) => l.amountPiasters,
    );
    const ledgerInPiasters = sum(
      activeLedger.filter((l) => l.entryType === 'chair_rent'),
      (l) => l.amountPiasters,
    );

    const drawer = (db.cashDrawers || []).find((d) => d.businessDate === businessDate) || null;
    const openingBalancePiasters = drawer ? drawer.openingBalancePiasters : 0;
    const expectedCashPiasters =
      openingBalancePiasters + cashSalesPiasters + ledgerInPiasters - cashExpensesPiasters - ledgerOutPiasters;

    return {
      businessDate,
      drawer,
      openingBalancePiasters,
      cashSalesPiasters,
      cardSalesPiasters,
      walletSalesPiasters,
      cashExpensesPiasters,
      cashLedgerOutPiasters: ledgerOutPiasters,
      cashLedgerInPiasters: ledgerInPiasters,
      expectedCashPiasters,
    };
  }

  function openCashDrawer(db, { businessDate, openingBalancePiasters, notes = '', actor }, now) {
    if (!Array.isArray(db.cashDrawers)) db.cashDrawers = [];
    const existing = db.cashDrawers.find((d) => d.businessDate === businessDate);
    if (existing) return fail('DRAWER_ALREADY_OPEN');
    const opening = validation.parsePiasters(openingBalancePiasters);
    if (!validation.isValidPiasters(opening, 0, 100000000)) return fail('NUMBER');

    const drawer = {
      id: nextId(db.cashDrawers),
      businessDate,
      status: 'open',
      openingBalancePiasters: opening,
      expectedCashPiasters: opening,
      actualCashPiasters: null,
      variancePiasters: 0,
      cashSalesPiasters: 0,
      cardSalesPiasters: 0,
      walletSalesPiasters: 0,
      cashExpensesPiasters: 0,
      cashLedgerOutPiasters: 0,
      notes: String(notes || '').trim().slice(0, 250),
      openedBy: actor?.id ?? null,
      openedByName: actor?.displayName || '',
      openedAt: (now || new Date()).toISOString(),
      closedBy: null,
      closedByName: '',
      closedAt: '',
    };
    db.cashDrawers.push(drawer);
    return { ok: true, drawer };
  }

  function closeCashDrawer(db, { businessDate, actualCashPiasters, notes = '', actor }, now) {
    if (!Array.isArray(db.cashDrawers)) db.cashDrawers = [];
    const drawer = db.cashDrawers.find((d) => d.businessDate === businessDate);
    if (!drawer) return fail('DRAWER_NOT_OPEN');
    if (drawer.status === 'closed') return fail('DRAWER_CLOSED');

    const actual = validation.parsePiasters(actualCashPiasters);
    if (!validation.isValidPiasters(actual, 0, 100000000)) return fail('NUMBER');

    const summary = computeDrawerSummary(db, businessDate);
    drawer.status = 'closed';
    drawer.expectedCashPiasters = summary.expectedCashPiasters;
    drawer.actualCashPiasters = actual;
    drawer.variancePiasters = actual - summary.expectedCashPiasters;
    drawer.cashSalesPiasters = summary.cashSalesPiasters;
    drawer.cardSalesPiasters = summary.cardSalesPiasters;
    drawer.walletSalesPiasters = summary.walletSalesPiasters;
    drawer.cashExpensesPiasters = summary.cashExpensesPiasters;
    drawer.cashLedgerOutPiasters = summary.cashLedgerOutPiasters;
    if (notes) drawer.notes = String(notes).trim().slice(0, 250);
    drawer.closedBy = actor?.id ?? null;
    drawer.closedByName = actor?.displayName || '';
    drawer.closedAt = (now || new Date()).toISOString();
    return { ok: true, drawer };
  }

  function report(db, from, to) {
    const inRange = (row) => !row.isVoided && row.date >= from && row.date <= to;
    const sales = db.sales.filter(inRange);
    const billedApptIds = new Set(db.sales.filter((s) => !s.isVoided).map((s) => s.appointmentId).filter(Boolean));
    const appointments = db.appointments.filter((a) => a.date >= from && a.date <= to);
    const unbilled = appointments.filter((a) => a.status === 'done' && !billedApptIds.has(a.id));

    const salesIncomePiasters = sum(sales, (s) => s.totalPiasters);
    const unbilledIncomePiasters = sum(unbilled, (a) => a.pricePiasters);
    const incomePiasters = salesIncomePiasters + unbilledIncomePiasters;

    const grossServicesPiasters = sum(sales, (s) => sum(s.lines.filter((l) => l.type === 'service'), (l) => l.pricePiasters * l.qty));
    const grossProductsPiasters = sum(sales, (s) => sum(s.lines.filter((l) => l.type === 'product'), (l) => l.pricePiasters * l.qty));
    const totalDiscountsPiasters = sum(sales, (s) => (s.discountPiasters || 0) + (s.loyaltyDiscountPiasters || 0));
    const totalTipsPiasters = sum(sales, (s) => s.tipPiasters || 0);

    const goodsPiasters = sum(sales, (s) => sum(s.lines, (l) => l.costPiasters * l.qty));
    const spentPiasters = sum(db.expenses.filter(inRange), (e) => e.amountPiasters);

    const byPayment = { cash: 0, card: 0, wallet: 0, unbilled: unbilledIncomePiasters };
    for (const s of sales) {
      if (Array.isArray(s.payments) && s.payments.length) {
        for (const p of s.payments) {
          if (Object.hasOwn(byPayment, p.method)) byPayment[p.method] += p.amountPiasters;
        }
      } else if (Object.hasOwn(byPayment, s.payment)) {
        byPayment[s.payment] += s.totalPiasters;
      }
    }

    const barbers = db.barbers.map((b) => {
      const bSales = sales.filter((s) => s.barberId === b.id);
      const bUnbilled = unbilled.filter((a) => a.barberId === b.id);
      const stmt = barberStatement(db, b.id, from, to);
      return {
        id: b.id,
        name: b.name,
        totalPiasters: sum(bSales, (s) => s.totalPiasters) + sum(bUnbilled, (a) => a.pricePiasters),
        tipsPiasters: stmt ? stmt.tipsPiasters : 0,
        netPayablePiasters: stmt ? stmt.netPayablePiasters : 0,
        doneCount: appointments.filter((a) => a.barberId === b.id && a.status === 'done').length,
        salesCount: bSales.length,
      };
    });

    const appointmentsStats = {
      total: appointments.length,
      confirmed: appointments.filter((a) => a.status === 'confirmed').length,
      done: appointments.filter((a) => a.status === 'done').length,
      cancelled: appointments.filter((a) => a.status === 'cancelled').length,
      noShow: appointments.filter((a) => a.status === 'no_show').length,
    };

    const queueInRange = (db.queueEntries || []).filter((q) => q.businessDate >= from && q.businessDate <= to);
    const queueStats = {
      total: queueInRange.length,
      active: queueInRange.filter((q) => ['waiting', 'called', 'in_progress'].includes(q.status)).length,
      done: queueInRange.filter((q) => q.status === 'done').length,
      cancelled: queueInRange.filter((q) => q.status === 'cancelled').length,
      noShow: queueInRange.filter((q) => q.status === 'no_show').length,
    };

    const totalNoShows = appointmentsStats.noShow + queueStats.noShow;
    const outcomeDenom = appointmentsStats.done + appointmentsStats.noShow + queueStats.done + queueStats.noShow;
    const noShowRatePct = outcomeDenom > 0 ? Math.round((totalNoShows / outcomeDenom) * 1000) / 10 : 0;

    // Top services across paid sales and unbilled completed appointments
    const serviceAgg = new Map();
    const bumpService = (serviceId, name, qty, revPiasters) => {
      const key = serviceId || name;
      const cur = serviceAgg.get(key) || { serviceId: serviceId || null, name, count: 0, revenuePiasters: 0 };
      cur.count += qty;
      cur.revenuePiasters += revPiasters;
      serviceAgg.set(key, cur);
    };
    for (const s of sales) {
      for (const l of s.lines.filter((x) => x.type === 'service')) {
        bumpService(l.id, l.name, l.qty, l.pricePiasters * l.qty);
      }
    }
    for (const a of unbilled) {
      if (Array.isArray(a.services) && a.services.length) {
        for (const s of a.services) bumpService(s.serviceId, s.serviceName, 1, s.pricePiasters);
      } else {
        const svc = db.services.find((x) => x.id === a.serviceId);
        bumpService(a.serviceId, svc?.name || 'خدمة', 1, a.pricePiasters);
      }
    }
    const topServices = [...serviceAgg.values()].sort((a, b) => b.count - a.count || b.revenuePiasters - a.revenuePiasters);

    // Peak hours across active/completed appointments and queue entries
    const hourCounts = new Map();
    const bumpHour = (minuteVal) => {
      if (!Number.isInteger(minuteVal)) return;
      const h = ((Math.floor(minuteVal / 60) % 24) + 24) % 24;
      hourCounts.set(h, (hourCounts.get(h) || 0) + 1);
    };
    for (const a of appointments) {
      if (['cancelled', 'no_show'].includes(a.status)) continue;
      bumpHour(a.start);
    }
    for (const q of queueInRange) {
      if (['cancelled', 'no_show'].includes(q.status)) continue;
      bumpHour(q.startedAtMin ?? q.joinedAtMin);
    }
    const peakHours = [...hourCounts.entries()]
      .map(([hour, count]) => ({
        hour,
        label: time.format12(hour * 60),
        count,
      }))
      .sort((a, b) => b.count - a.count || a.hour - b.hour);

    // Returning customers among customers active in this range
    const allCustMap = new Map(customers(db).map((c) => [c.phone, c]));
    const rangePhones = new Set();
    for (const a of appointments) {
      if (a.phone && !['cancelled', 'no_show'].includes(a.status)) rangePhones.add(a.phone);
    }
    for (const q of queueInRange) {
      if (q.phone && !['cancelled', 'no_show'].includes(q.status)) rangePhones.add(q.phone);
    }
    for (const s of sales) {
      if (s.phone) rangePhones.add(s.phone);
    }
    let returningCustomersCount = 0;
    for (const phone of rangePhones) {
      if ((allCustMap.get(phone)?.visits || 0) >= 2) returningCustomersCount += 1;
    }
    const rangeCustomersCount = rangePhones.size;
    const returningRatePct = rangeCustomersCount > 0
      ? Math.round((returningCustomersCount / rangeCustomersCount) * 1000) / 10
      : 0;

    return {
      incomePiasters,
      salesIncomePiasters,
      unbilledIncomePiasters,
      servicesIncomePiasters: grossServicesPiasters + unbilledIncomePiasters,
      productsIncomePiasters: grossProductsPiasters,
      totalDiscountsPiasters,
      totalTipsPiasters,
      goodsPiasters,
      spentPiasters,
      profitPiasters: incomePiasters - goodsPiasters - spentPiasters,
      byPayment,
      barbers,
      appointmentsStats,
      queueStats,
      noShowRatePct,
      topServices,
      peakHours,
      returningCustomers: {
        rangeCustomersCount,
        returningCustomersCount,
        returningRatePct,
      },
    };
  }

  function managerOverview(db, businessDate) {
    const todayReport = report(db, businessDate, businessDate);
    const drawer = computeDrawerSummary(db, businessDate);
    const todayAppointments = db.appointments.filter((a) => a.date === businessDate);
    const todayQueue = (db.queueEntries || []).filter((q) => q.businessDate === businessDate);
    const lowStockProducts = db.products.filter((p) => p.isActive && p.stock <= p.minStock);

    return {
      businessDate,
      todayIncomePiasters: todayReport.incomePiasters,
      todayProfitPiasters: todayReport.profitPiasters,
      todayBookedCount: todayAppointments.filter((a) => !['cancelled', 'no_show'].includes(a.status)).length,
      todayDoneCount: todayAppointments.filter((a) => a.status === 'done').length,
      queueActiveCount: todayQueue.filter((q) => ['waiting', 'called', 'in_progress'].includes(q.status)).length,
      todayNoShowCount: todayAppointments.filter((a) => a.status === 'no_show').length + todayQueue.filter((q) => q.status === 'no_show').length,
      lowStockProducts: lowStockProducts.map((p) => ({ id: p.id, name: p.name, stock: p.stock, minStock: p.minStock })),
      lowStockCount: lowStockProducts.length,
      pendingPhotosCount: (db.barberPhotos || []).filter((p) => p.status === 'pending').length,
      pendingRequestsCount: (db.requests || []).filter((r) => r.status === 'pending').length,
      drawerStatus: drawer.drawer?.status || 'unopened',
      expectedCashPiasters: drawer.expectedCashPiasters,
    };
  }

  function customers(db) {
    const map = new Map();
    const billedIds = new Set(db.sales.filter((s) => !s.isVoided).map((s) => s.appointmentId).filter(Boolean));

    const touch = (phone, name) => {
      if (!phone) return null;
      const entry = map.get(phone) || {
        phone,
        name: name || 'عميل',
        visits: 0,
        totalBookings: 0,
        cancelled: 0,
        noShow: 0,
        totalSpentPiasters: 0,
        last: '',
      };
      if (name) entry.name = name;
      map.set(phone, entry);
      return entry;
    };

    for (const a of db.appointments) {
      const entry = touch(a.phone, a.customerName);
      if (!entry) continue;
      if (a.status !== 'cancelled') entry.totalBookings += 1;
      if (a.status === 'cancelled') entry.cancelled += 1;
      if (a.status === 'no_show') entry.noShow += 1;
      if (a.status === 'done') {
        entry.visits += 1;
        if (a.date > entry.last) entry.last = a.date;
        if (!billedIds.has(a.id)) entry.totalSpentPiasters += a.pricePiasters;
      }
    }

    for (const s of db.sales.filter((x) => !x.isVoided)) {
      const entry = touch(s.phone, s.customerName);
      if (!entry) continue;
      entry.totalSpentPiasters += s.totalPiasters;
      if (!s.appointmentId) {
        entry.visits += 1;
        if (s.date > entry.last) entry.last = s.date;
      }
    }

    return [...map.values()].sort((a, b) => b.visits - a.visits || b.totalSpentPiasters - a.totalSpentPiasters);
  }

  Salon.shop = {
    PAYMENTS,
    SINGLE_PAYMENTS,
    EXPENSE_CATEGORIES,
    LEDGER_TYPES,
    MOVEMENT_TYPES,
    PAY_MODELS,
    saveProduct,
    recordStockMovement,
    addStockPurchase,
    adjustStock,
    createSale,
    voidSale,
    removeSale: voidSale,
    addExpense,
    voidExpense,
    removeExpense: voidExpense,
    addBarberLedgerEntry,
    voidBarberLedgerEntry,
    barberStatement,
    computeDrawerSummary,
    openCashDrawer,
    closeCashDrawer,
    report,
    managerOverview,
    customers,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.shop;
  }
})(globalThis);
