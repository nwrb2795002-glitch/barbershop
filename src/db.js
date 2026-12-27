const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const config = require('./config');
const auth = require('./auth');
const { runMigrations } = require('./migrations');
const { createRateLimiter } = require('./rateLimit');
const time = require('./logic/time');
const validation = require('./logic/validation');
const booking = require('./logic/booking');
const queue = require('./logic/queue');
const admin = require('./logic/admin');
const retention = require('./logic/retention');

function openSqlite(dbPath) {
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  runMigrations(sqlite);
  return sqlite;
}

function openDatabaseUrl(dbPath) {
  const schema = config.DB_SCHEMA_PER_PATH
    ? `t_${crypto.createHash('sha1').update(dbPath).digest('hex').slice(0, 16)}`
    : config.DB_SCHEMA;
  return require('./pg/bridge').openPostgres(config.DATABASE_URL, schema, config.DATABASE_CA);
}

function createDatabase(dbPath = config.DB_PATH, uploadsDir = config.UPLOADS_DIR, nowFn = () => new Date()) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  fs.mkdirSync(uploadsDir, { recursive: true });

  const sqlite = config.DATABASE_URL ? openDatabaseUrl(dbPath) : openSqlite(dbPath);

  const rateLimiter = createRateLimiter(sqlite, nowFn);

  function isSetupCompleted() {
    const row = sqlite.prepare('SELECT setup_completed FROM settings WHERE id = 1').get();
    if (!row || !row.setup_completed) return false;
    const hasAdmin = sqlite.prepare("SELECT 1 FROM users WHERE role = 'admin' AND is_active = 1 LIMIT 1").get();
    return Boolean(hasAdmin);
  }

  // One query per child table instead of one per parent row.
  function grouped(sql) {
    const map = new Map();
    for (const row of sqlite.prepare(sql).all()) {
      if (!map.has(row.owner_id)) map.set(row.owner_id, []);
      map.get(row.owner_id).push(row);
    }
    return { all: (id) => map.get(id) || [] };
  }

  // Remote database only: reuse the last read until this server writes (or 15s pass).
  let cache = null;
  function readState() {
    if (!config.DATABASE_URL) return loadState();
    if (!cache || cache.version !== sqlite.version() || Date.now() - cache.at > 15000) {
      cache = { version: sqlite.version(), at: Date.now(), state: loadState() };
    }
    return structuredClone(cache.state);
  }

  function loadState() {
    const salonRow = sqlite.prepare(`
      SELECT setup_completed, name, about, address, phone, slot_step, max_days_ahead,
             buffer_min, max_open_bookings_per_phone, cancel_cutoff_min, cancellation_policy,
             no_show_deposit_threshold, require_deposit_always, deposit_type, deposit_value,
             vodafone_cash_number, instapay_handle,
             loyalty_enabled, loyalty_target_visits, loyalty_reward_type, loyalty_reward_value
      FROM settings WHERE id = 1
    `).get();
    const barbers = sqlite.prepare(`
      SELECT id, name, specialty, buffer_min, pay_model, commission_pct, product_commission_pct,
             fixed_salary_piasters, chair_rent_piasters, chair_rent_period, is_active
      FROM barbers ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      name: r.name,
      specialty: r.specialty || '',
      bufferMin: r.buffer_min ?? null,
      payModel: r.pay_model || 'commission',
      commissionPct: r.commission_pct ?? 50,
      productCommissionPct: r.product_commission_pct ?? 0,
      fixedSalaryPiasters: r.fixed_salary_piasters || 0,
      chairRentPiasters: r.chair_rent_piasters || 0,
      chairRentPeriod: r.chair_rent_period || 'daily',
      isActive: Boolean(r.is_active),
    }));
    const services = sqlite.prepare('SELECT id, name, duration_min, price_piasters, is_active FROM services ORDER BY id').all().map((r) => ({
      id: r.id,
      name: r.name,
      durationMin: r.duration_min,
      pricePiasters: r.price_piasters,
      isActive: Boolean(r.is_active),
    }));
    const barberServices = sqlite.prepare(
      'SELECT barber_id, service_id, duration_min, price_piasters, is_available FROM barber_services ORDER BY barber_id, service_id',
    ).all().map((r) => ({
      barberId: r.barber_id,
      serviceId: r.service_id,
      durationMin: r.duration_min ?? null,
      pricePiasters: r.price_piasters ?? null,
      isAvailable: Boolean(r.is_available),
    }));
    const workingHours = sqlite.prepare('SELECT weekday, is_closed, open_min, close_min FROM working_hours ORDER BY weekday').all().map((r) => ({
      isClosed: Boolean(r.is_closed),
      open: r.open_min,
      close: r.close_min,
    }));
    const barberWorkingHours = sqlite.prepare(
      'SELECT barber_id, weekday, is_closed, open_min, close_min FROM barber_working_hours ORDER BY barber_id, weekday',
    ).all().map((r) => ({
      barberId: r.barber_id,
      weekday: r.weekday,
      isClosed: Boolean(r.is_closed),
      open: r.open_min,
      close: r.close_min,
    }));
    const barberBreaks = sqlite.prepare(
      'SELECT id, barber_id, weekday, date, start_min, end_min, label FROM barber_breaks ORDER BY id',
    ).all().map((r) => ({
      id: r.id,
      barberId: r.barber_id,
      weekday: r.weekday ?? null,
      date: r.date || null,
      startMin: r.start_min,
      endMin: r.end_min,
      label: r.label || 'راحة',
    }));
    const daysOff = sqlite.prepare('SELECT date, barber_id, reason FROM days_off ORDER BY date, id').all().map((r) => ({
      date: r.date,
      barberId: r.barber_id,
      reason: r.reason || '',
    }));
    const customerProfiles = sqlite.prepare(
      'SELECT phone, name, user_id, no_show_count, late_cancel_count, loyalty_stamps, notes, updated_at FROM customer_profiles ORDER BY phone',
    ).all().map((r) => ({
      phone: r.phone,
      name: r.name || '',
      userId: r.user_id ?? null,
      noShowCount: r.no_show_count || 0,
      lateCancelCount: r.late_cancel_count || 0,
      loyaltyStamps: r.loyalty_stamps || 0,
      notes: r.notes || '',
      updatedAt: r.updated_at || '',
    }));

    const apptSvcStmt = grouped('SELECT appointment_id AS owner_id, service_id, service_name, duration_min, price_piasters FROM appointment_services ORDER BY sort_order, id');
    const appointments = sqlite.prepare(`
      SELECT id, code, customer_user_id, customer_name, phone, barber_id, service_id, date,
             start_min, duration_min, price_piasters, notes, source, status,
             deposit_required_piasters, deposit_method, deposit_reference, deposit_proof_path,
             deposit_status, deposit_verified_by, deposit_verified_at, started_at, started_at_min,
             completed_at, cancelled_at, cancel_reason, rescheduled_count, created_at
      FROM appointments ORDER BY id
    `).all().map((r) => {
      const svcs = apptSvcStmt.all(r.id).map((s) => ({
        serviceId: s.service_id,
        serviceName: s.service_name,
        durationMin: s.duration_min,
        pricePiasters: s.price_piasters,
      }));
      return {
        id: r.id,
        code: r.code,
        customerUserId: r.customer_user_id ?? null,
        customerName: r.customer_name,
        phone: r.phone,
        barberId: r.barber_id,
        serviceId: r.service_id,
        serviceIds: svcs.length ? svcs.map((s) => s.serviceId) : [r.service_id],
        services: svcs,
        date: r.date,
        start: r.start_min,
        duration: r.duration_min,
        pricePiasters: r.price_piasters,
        notes: r.notes || '',
        source: r.source || 'online',
        status: r.status,
        depositRequiredPiasters: r.deposit_required_piasters || 0,
        depositMethod: r.deposit_method || '',
        depositReference: r.deposit_reference || '',
        depositProofPath: r.deposit_proof_path || '',
        depositStatus: r.deposit_status || 'none',
        depositVerifiedBy: r.deposit_verified_by ?? null,
        depositVerifiedAt: r.deposit_verified_at || '',
        startedAt: r.started_at || '',
        startedAtMin: r.started_at_min ?? null,
        completedAt: r.completed_at || '',
        cancelledAt: r.cancelled_at || '',
        cancelReason: r.cancel_reason || '',
        rescheduledCount: r.rescheduled_count || 0,
        createdAt: r.created_at,
      };
    });

    const qSvcStmt = grouped('SELECT queue_entry_id AS owner_id, service_id, service_name, duration_min, price_piasters FROM queue_entry_services ORDER BY sort_order, id');
    const queueEntries = sqlite.prepare(`
      SELECT id, ticket_code, daily_number, business_date, customer_user_id, customer_name, phone,
             barber_id, requested_any, duration_min, price_piasters, source, status, notes,
             joined_at_min, called_at, started_at, started_at_min, completed_at, created_at
      FROM queue_entries ORDER BY id
    `).all().map((r) => {
      const svcs = qSvcStmt.all(r.id).map((s) => ({
        serviceId: s.service_id,
        serviceName: s.service_name,
        durationMin: s.duration_min,
        pricePiasters: s.price_piasters,
      }));
      return {
        id: r.id,
        ticketCode: r.ticket_code,
        dailyNumber: r.daily_number,
        businessDate: r.business_date,
        customerUserId: r.customer_user_id ?? null,
        customerName: r.customer_name,
        phone: r.phone || '',
        barberId: r.barber_id,
        requestedAny: Boolean(r.requested_any),
        serviceIds: svcs.map((s) => s.serviceId),
        services: svcs,
        duration: r.duration_min,
        pricePiasters: r.price_piasters,
        source: r.source || 'reception',
        status: r.status,
        notes: r.notes || '',
        joinedAtMin: r.joined_at_min,
        calledAt: r.called_at || '',
        startedAt: r.started_at || '',
        startedAtMin: r.started_at_min ?? null,
        completedAt: r.completed_at || '',
        createdAt: r.created_at,
      };
    });

    const waitlistEntries = sqlite.prepare(`
      SELECT id, customer_user_id, customer_name, phone, barber_id, date, service_ids_json,
             duration_min, preferred_period, status, notified_at, notes, created_at
      FROM waitlist_entries ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      customerUserId: r.customer_user_id ?? null,
      customerName: r.customer_name,
      phone: r.phone,
      barberId: r.barber_id ?? null,
      date: r.date,
      serviceIds: JSON.parse(r.service_ids_json || '[]'),
      durationMin: r.duration_min,
      preferredPeriod: r.preferred_period || 'any',
      status: r.status,
      notifiedAt: r.notified_at || '',
      notes: r.notes || '',
      createdAt: r.created_at,
    }));

    const notifications = sqlite.prepare(`
      SELECT id, target_role, target_user_id, kind, title, body, meta_json, is_read, created_at
      FROM notifications ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      targetRole: r.target_role,
      targetUserId: r.target_user_id ?? null,
      kind: r.kind,
      title: r.title,
      body: r.body,
      meta: JSON.parse(r.meta_json || '{}'),
      isRead: Boolean(r.is_read),
      createdAt: r.created_at,
    }));
    const requestsRows = sqlite.prepare(
      'SELECT id, code, customer_user_id, customer_name, phone, barber_id, service_id, date, start_min, details, offered_price_piasters, photo_path, status, reply_note, appointment_id, booking_code, created_at, pay_method, pay_reference FROM requests ORDER BY id',
    ).all().map((r) => ({
      id: r.id,
      code: r.code,
      customerUserId: r.customer_user_id ?? null,
      name: r.customer_name,
      phone: r.phone,
      barberId: r.barber_id,
      serviceId: r.service_id,
      date: r.date,
      start: r.start_min,
      details: r.details,
      pricePiasters: r.offered_price_piasters,
      photo: r.photo_path || '',
      payMethod: r.pay_method || '',
      payReference: r.pay_reference || '',
      status: r.status,
      replyNote: r.reply_note || '',
      appointmentId: r.appointment_id,
      bookingCode: r.booking_code || '',
      createdAt: r.created_at,
    }));
    const products = sqlite.prepare('SELECT id, name, price_piasters, cost_piasters, stock, min_stock, is_active FROM products ORDER BY id').all().map((r) => ({
      id: r.id,
      name: r.name,
      pricePiasters: r.price_piasters,
      costPiasters: r.cost_piasters,
      stock: r.stock,
      minStock: r.min_stock,
      isActive: Boolean(r.is_active),
    }));
    const itemStmt = grouped('SELECT sale_id AS owner_id, item_type, item_id, item_name, qty, unit_price_piasters, unit_cost_piasters FROM sale_items ORDER BY id');
    const payStmt = grouped('SELECT sale_id AS owner_id, method, amount_piasters, reference FROM sale_payments ORDER BY id');
    const sales = sqlite.prepare(`
      SELECT id, date, appointment_id, queue_entry_id, barber_id, customer_user_id, customer_name, phone,
             subtotal_piasters, discount_piasters, loyalty_discount_piasters, deposit_applied_piasters,
             total_piasters, tip_piasters, payment, idempotency_key, created_by, created_at,
             is_voided, void_reason, voided_by, voided_at
      FROM sales ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      date: r.date,
      appointmentId: r.appointment_id ?? null,
      queueEntryId: r.queue_entry_id ?? null,
      barberId: r.barber_id,
      customerUserId: r.customer_user_id ?? null,
      customerName: r.customer_name || '',
      phone: r.phone || '',
      subtotalPiasters: r.subtotal_piasters || (r.total_piasters + r.discount_piasters),
      discountPiasters: r.discount_piasters,
      loyaltyDiscountPiasters: r.loyalty_discount_piasters || 0,
      depositAppliedPiasters: r.deposit_applied_piasters || 0,
      totalPiasters: r.total_piasters,
      tipPiasters: r.tip_piasters || 0,
      payment: r.payment,
      idempotencyKey: r.idempotency_key || null,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at,
      isVoided: Boolean(r.is_voided),
      voidReason: r.void_reason || '',
      voidedBy: r.voided_by ?? null,
      voidedAt: r.voided_at || '',
      lines: itemStmt.all(r.id).map((l) => ({
        type: l.item_type,
        id: l.item_id,
        name: l.item_name,
        qty: l.qty,
        pricePiasters: l.unit_price_piasters,
        costPiasters: l.unit_cost_piasters,
      })),
      payments: payStmt.all(r.id).map((p) => ({
        method: p.method,
        amountPiasters: p.amount_piasters,
        reference: p.reference || '',
      })),
    }));
    const expenses = sqlite.prepare(`
      SELECT id, date, category, title, amount_piasters, paid_from_drawer, idempotency_key,
             created_by, created_at, is_voided, void_reason, voided_by, voided_at
      FROM expenses ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      date: r.date,
      category: r.category || 'عام',
      title: r.title,
      amountPiasters: r.amount_piasters,
      paidFromDrawer: Boolean(r.paid_from_drawer),
      idempotencyKey: r.idempotency_key || null,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at,
      isVoided: Boolean(r.is_voided),
      voidReason: r.void_reason || '',
      voidedBy: r.voided_by ?? null,
      voidedAt: r.voided_at || '',
    }));
    const stockMovements = sqlite.prepare(`
      SELECT id, product_id, movement_type, qty_delta, unit_cost_piasters, total_cost_piasters,
             supplier, note, ref_type, ref_id, idempotency_key, created_by, created_at
      FROM stock_movements ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      productId: r.product_id,
      movementType: r.movement_type,
      qtyDelta: r.qty_delta,
      unitCostPiasters: r.unit_cost_piasters,
      totalCostPiasters: r.total_cost_piasters,
      supplier: r.supplier || '',
      note: r.note || '',
      refType: r.ref_type || '',
      refId: r.ref_id ?? null,
      idempotencyKey: r.idempotency_key || null,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at,
    }));
    const barberLedger = sqlite.prepare(`
      SELECT id, barber_id, date, entry_type, amount_piasters, paid_from_drawer, note,
             idempotency_key, created_by, created_at, is_voided, void_reason, voided_by, voided_at
      FROM barber_ledger ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      barberId: r.barber_id,
      date: r.date,
      entryType: r.entry_type,
      amountPiasters: r.amount_piasters,
      paidFromDrawer: Boolean(r.paid_from_drawer),
      note: r.note || '',
      idempotencyKey: r.idempotency_key || null,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at,
      isVoided: Boolean(r.is_voided),
      voidReason: r.void_reason || '',
      voidedBy: r.voided_by ?? null,
      voidedAt: r.voided_at || '',
    }));
    const cashDrawers = sqlite.prepare(`
      SELECT id, business_date, status, opening_balance_piasters, expected_cash_piasters,
             actual_cash_piasters, variance_piasters, cash_sales_piasters, card_sales_piasters,
             wallet_sales_piasters, cash_expenses_piasters, cash_ledger_out_piasters,
             notes, opened_by, opened_by_name, opened_at, closed_by, closed_by_name, closed_at
      FROM cash_drawers ORDER BY business_date DESC
    `).all().map((r) => ({
      id: r.id,
      businessDate: r.business_date,
      status: r.status,
      openingBalancePiasters: r.opening_balance_piasters,
      expectedCashPiasters: r.expected_cash_piasters,
      actualCashPiasters: r.actual_cash_piasters ?? null,
      variancePiasters: r.variance_piasters,
      cashSalesPiasters: r.cash_sales_piasters,
      cardSalesPiasters: r.card_sales_piasters,
      walletSalesPiasters: r.wallet_sales_piasters,
      cashExpensesPiasters: r.cash_expenses_piasters,
      cashLedgerOutPiasters: r.cash_ledger_out_piasters,
      notes: r.notes || '',
      openedBy: r.opened_by ?? null,
      openedByName: r.opened_by_name || '',
      openedAt: r.opened_at || '',
      closedBy: r.closed_by ?? null,
      closedByName: r.closed_by_name || '',
      closedAt: r.closed_at || '',
    }));
    const reviews = sqlite.prepare(`
      SELECT id, appointment_id, queue_entry_id, barber_id, customer_user_id,
             customer_phone, customer_name, rating, comment, is_visible, created_at
      FROM reviews ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      appointmentId: r.appointment_id ?? null,
      queueEntryId: r.queue_entry_id ?? null,
      barberId: r.barber_id,
      customerUserId: r.customer_user_id ?? null,
      customerPhone: r.customer_phone || '',
      customerName: r.customer_name || '',
      rating: r.rating,
      comment: r.comment || '',
      isVisible: Boolean(r.is_visible),
      createdAt: r.created_at,
    }));
    const barberPhotos = sqlite.prepare(`
      SELECT id, barber_id, photo_path, caption, status, uploaded_by, reviewed_by,
             review_note, created_at, reviewed_at
      FROM barber_photos ORDER BY id
    `).all().map((r) => ({
      id: r.id,
      barberId: r.barber_id,
      photoPath: r.photo_path,
      caption: r.caption || '',
      status: r.status || 'pending',
      uploadedBy: r.uploaded_by ?? null,
      reviewedBy: r.reviewed_by ?? null,
      reviewNote: r.review_note || '',
      createdAt: r.created_at,
      reviewedAt: r.reviewed_at || '',
    }));

    return {
      version: 5,
      setupCompleted: Boolean(salonRow?.setup_completed),
      salon: {
        name: salonRow.name,
        about: salonRow.about,
        address: salonRow.address,
        phone: salonRow.phone || '',
        slotStep: salonRow.slot_step,
        maxDaysAhead: salonRow.max_days_ahead,
        bufferMin: salonRow.buffer_min || 0,
        maxOpenBookingsPerPhone: salonRow.max_open_bookings_per_phone || 2,
        cancelCutoffMin: salonRow.cancel_cutoff_min ?? 60,
        cancellationPolicy: salonRow.cancellation_policy || '',
        noShowDepositThreshold: salonRow.no_show_deposit_threshold ?? 2,
        requireDepositAlways: Boolean(salonRow.require_deposit_always),
        depositType: salonRow.deposit_type || 'percent',
        depositValue: salonRow.deposit_value ?? 50,
        vodafoneCashNumber: salonRow.vodafone_cash_number || '',
        instapayHandle: salonRow.instapay_handle || '',
        loyaltyEnabled: Boolean(salonRow.loyalty_enabled),
        loyaltyTargetVisits: salonRow.loyalty_target_visits ?? 10,
        loyaltyRewardType: salonRow.loyalty_reward_type || 'free_cheapest_service',
        loyaltyRewardValue: salonRow.loyalty_reward_value ?? 0,
      },
      barbers,
      services,
      barberServices,
      workingHours,
      barberWorkingHours,
      barberBreaks,
      daysOff,
      customerProfiles,
      appointments,
      queueEntries,
      waitlistEntries,
      notifications,
      requests: requestsRows,
      products,
      stockMovements,
      sales,
      expenses,
      barberLedger,
      cashDrawers,
      reviews,
      barberPhotos,
    };
  }

  function writeState(before, after) {
    const nowIso = nowFn().toISOString();

    if (JSON.stringify(before.salon) !== JSON.stringify(after.salon)) {
      sqlite.prepare(`
        UPDATE settings
        SET name = ?, about = ?, address = ?, phone = ?, slot_step = ?, max_days_ahead = ?,
            buffer_min = ?, max_open_bookings_per_phone = ?, cancel_cutoff_min = ?,
            cancellation_policy = ?, no_show_deposit_threshold = ?, require_deposit_always = ?,
            deposit_type = ?, deposit_value = ?, vodafone_cash_number = ?, instapay_handle = ?,
            loyalty_enabled = ?, loyalty_target_visits = ?, loyalty_reward_type = ?, loyalty_reward_value = ?
        WHERE id = 1
      `).run(
        after.salon.name,
        after.salon.about,
        after.salon.address,
        after.salon.phone || '',
        Number(after.salon.slotStep) || 15,
        Number(after.salon.maxDaysAhead) || 14,
        Number(after.salon.bufferMin) || 0,
        Number(after.salon.maxOpenBookingsPerPhone) || 2,
        after.salon.cancelCutoffMin ?? 60,
        after.salon.cancellationPolicy || '',
        after.salon.noShowDepositThreshold ?? 2,
        after.salon.requireDepositAlways ? 1 : 0,
        after.salon.depositType || 'percent',
        after.salon.depositValue ?? 50,
        after.salon.vodafoneCashNumber || '',
        after.salon.instapayHandle || '',
        after.salon.loyaltyEnabled ? 1 : 0,
        Number(after.salon.loyaltyTargetVisits) || 10,
        after.salon.loyaltyRewardType || 'free_cheapest_service',
        Number(after.salon.loyaltyRewardValue) || 0,
      );
    }

    syncById(
      before.barbers,
      after.barbers,
      (r) => sqlite.prepare(`
        INSERT INTO barbers (
          id, name, specialty, buffer_min, pay_model, commission_pct, product_commission_pct,
          fixed_salary_piasters, chair_rent_piasters, chair_rent_period, is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          specialty = excluded.specialty,
          buffer_min = excluded.buffer_min,
          pay_model = excluded.pay_model,
          commission_pct = excluded.commission_pct,
          product_commission_pct = excluded.product_commission_pct,
          fixed_salary_piasters = excluded.fixed_salary_piasters,
          chair_rent_piasters = excluded.chair_rent_piasters,
          chair_rent_period = excluded.chair_rent_period,
          is_active = excluded.is_active
      `).run(
        r.id, r.name, r.specialty || '', r.bufferMin ?? null,
        r.payModel || 'commission', r.commissionPct ?? 50, r.productCommissionPct ?? 0,
        r.fixedSalaryPiasters || 0, r.chairRentPiasters || 0, r.chairRentPeriod || 'daily',
        r.isActive ? 1 : 0,
      ),
      (id) => sqlite.prepare('DELETE FROM barbers WHERE id = ?').run(id),
    );

    syncById(
      before.services,
      after.services,
      (r) => sqlite.prepare(`
        INSERT INTO services (id, name, duration_min, price_piasters, is_active) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          duration_min = excluded.duration_min,
          price_piasters = excluded.price_piasters,
          is_active = excluded.is_active
      `).run(r.id, r.name, r.durationMin, r.pricePiasters, r.isActive ? 1 : 0),
      (id) => sqlite.prepare('DELETE FROM services WHERE id = ?').run(id),
    );

    if (JSON.stringify(before.barberServices) !== JSON.stringify(after.barberServices)) {
      const keyOf = (x) => `${x.barberId}:${x.serviceId}`;
      const beforeMap = new Map(before.barberServices.map((x) => [keyOf(x), x]));
      const afterMap = new Map(after.barberServices.map((x) => [keyOf(x), x]));
      for (const [k, oldRow] of beforeMap) {
        if (!afterMap.has(k)) {
          sqlite.prepare('DELETE FROM barber_services WHERE barber_id = ? AND service_id = ?').run(oldRow.barberId, oldRow.serviceId);
        }
      }
      const upsertBs = sqlite.prepare(`
        INSERT INTO barber_services (barber_id, service_id, duration_min, price_piasters, is_available)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(barber_id, service_id) DO UPDATE SET
          duration_min = excluded.duration_min,
          price_piasters = excluded.price_piasters,
          is_available = excluded.is_available
      `);
      for (const [k, row] of afterMap) {
        if (JSON.stringify(beforeMap.get(k)) !== JSON.stringify(row)) {
          upsertBs.run(row.barberId, row.serviceId, row.durationMin ?? null, row.pricePiasters ?? null, row.isAvailable ? 1 : 0);
        }
      }
    }

    if (JSON.stringify(before.barberWorkingHours) !== JSON.stringify(after.barberWorkingHours)) {
      const keyOf = (x) => `${x.barberId}:${x.weekday}`;
      const beforeMap = new Map(before.barberWorkingHours.map((x) => [keyOf(x), x]));
      const afterMap = new Map(after.barberWorkingHours.map((x) => [keyOf(x), x]));
      for (const [k, oldRow] of beforeMap) {
        if (!afterMap.has(k)) {
          sqlite.prepare('DELETE FROM barber_working_hours WHERE barber_id = ? AND weekday = ?').run(oldRow.barberId, oldRow.weekday);
        }
      }
      const upsertBh = sqlite.prepare(`
        INSERT INTO barber_working_hours (barber_id, weekday, is_closed, open_min, close_min)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(barber_id, weekday) DO UPDATE SET
          is_closed = excluded.is_closed,
          open_min = excluded.open_min,
          close_min = excluded.close_min
      `);
      for (const [k, row] of afterMap) {
        if (JSON.stringify(beforeMap.get(k)) !== JSON.stringify(row)) {
          upsertBh.run(row.barberId, row.weekday, row.isClosed ? 1 : 0, row.open, row.close);
        }
      }
    }

    syncById(
      before.barberBreaks,
      after.barberBreaks,
      (r) => sqlite.prepare(`
        INSERT INTO barber_breaks (id, barber_id, weekday, date, start_min, end_min, label)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          barber_id = excluded.barber_id,
          weekday = excluded.weekday,
          date = excluded.date,
          start_min = excluded.start_min,
          end_min = excluded.end_min,
          label = excluded.label
      `).run(r.id, r.barberId, r.weekday ?? null, r.date ?? null, r.startMin, r.endMin, r.label || 'راحة'),
      (id) => sqlite.prepare('DELETE FROM barber_breaks WHERE id = ?').run(id),
    );

    if (JSON.stringify(before.workingHours) !== JSON.stringify(after.workingHours)) {
      const stmt = sqlite.prepare(`
        INSERT INTO working_hours (weekday, is_closed, open_min, close_min) VALUES (?, ?, ?, ?)
        ON CONFLICT(weekday) DO UPDATE SET
          is_closed = excluded.is_closed,
          open_min = excluded.open_min,
          close_min = excluded.close_min
      `);
      after.workingHours.forEach((h, day) => stmt.run(day, h.isClosed ? 1 : 0, h.open, h.close));
    }

    if (JSON.stringify(before.daysOff) !== JSON.stringify(after.daysOff)) {
      const keyOf = (o) => `${o.date}:${o.barberId ?? 'ALL'}`;
      const beforeMap = new Map(before.daysOff.map((o) => [keyOf(o), o]));
      const afterMap = new Map(after.daysOff.map((o) => [keyOf(o), o]));

      for (const [k, oldOff] of beforeMap) {
        if (!afterMap.has(k)) {
          if (oldOff.barberId === null) {
            sqlite.prepare('DELETE FROM days_off WHERE date = ? AND barber_id IS NULL').run(oldOff.date);
          } else {
            sqlite.prepare('DELETE FROM days_off WHERE date = ? AND barber_id = ?').run(oldOff.date, oldOff.barberId);
          }
        }
      }
      for (const [k, newOff] of afterMap) {
        const oldOff = beforeMap.get(k);
        if (!oldOff) {
          sqlite.prepare('INSERT INTO days_off (date, barber_id, reason) VALUES (?, ?, ?)').run(
            newOff.date,
            newOff.barberId ?? null,
            newOff.reason || '',
          );
        } else if (oldOff.reason !== newOff.reason) {
          if (newOff.barberId === null) {
            sqlite.prepare('UPDATE days_off SET reason = ? WHERE date = ? AND barber_id IS NULL').run(newOff.reason || '', newOff.date);
          } else {
            sqlite.prepare('UPDATE days_off SET reason = ? WHERE date = ? AND barber_id = ?').run(newOff.reason || '', newOff.date, newOff.barberId);
          }
        }
      }
    }

    if (JSON.stringify(before.customerProfiles) !== JSON.stringify(after.customerProfiles)) {
      const upsertProf = sqlite.prepare(`
        INSERT INTO customer_profiles (phone, name, user_id, no_show_count, late_cancel_count, loyalty_stamps, notes, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(phone) DO UPDATE SET
          name = excluded.name,
          user_id = COALESCE(excluded.user_id, customer_profiles.user_id),
          no_show_count = excluded.no_show_count,
          late_cancel_count = excluded.late_cancel_count,
          loyalty_stamps = excluded.loyalty_stamps,
          notes = excluded.notes,
          updated_at = excluded.updated_at
      `);
      const beforeProf = new Map(before.customerProfiles.map((p) => [p.phone, JSON.stringify(p)]));
      for (const p of after.customerProfiles) {
        if (beforeProf.get(p.phone) !== JSON.stringify(p)) {
          upsertProf.run(p.phone, p.name || '', p.userId ?? null, p.noShowCount || 0, p.lateCancelCount || 0, p.loyaltyStamps || 0, p.notes || '', p.updatedAt || nowIso);
        }
      }
    }

    syncById(
      before.appointments,
      after.appointments,
      (r) => {
        sqlite.prepare(`
          INSERT INTO appointments (
            id, code, customer_user_id, customer_name, phone, barber_id, service_id, date,
            start_min, duration_min, price_piasters, notes, source, status,
            deposit_required_piasters, deposit_method, deposit_reference, deposit_proof_path,
            deposit_status, deposit_verified_by, deposit_verified_at, started_at, started_at_min,
            completed_at, cancelled_at, cancel_reason, rescheduled_count, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            code = excluded.code,
            customer_user_id = excluded.customer_user_id,
            customer_name = excluded.customer_name,
            phone = excluded.phone,
            barber_id = excluded.barber_id,
            service_id = excluded.service_id,
            date = excluded.date,
            start_min = excluded.start_min,
            duration_min = excluded.duration_min,
            price_piasters = excluded.price_piasters,
            notes = excluded.notes,
            source = excluded.source,
            status = excluded.status,
            deposit_required_piasters = excluded.deposit_required_piasters,
            deposit_method = excluded.deposit_method,
            deposit_reference = excluded.deposit_reference,
            deposit_proof_path = excluded.deposit_proof_path,
            deposit_status = excluded.deposit_status,
            deposit_verified_by = excluded.deposit_verified_by,
            deposit_verified_at = excluded.deposit_verified_at,
            started_at = excluded.started_at,
            started_at_min = excluded.started_at_min,
            completed_at = excluded.completed_at,
            cancelled_at = excluded.cancelled_at,
            cancel_reason = excluded.cancel_reason,
            rescheduled_count = excluded.rescheduled_count
        `).run(
          r.id, r.code, r.customerUserId ?? null, r.customerName, r.phone, r.barberId, r.serviceId,
          r.date, r.start, r.duration, r.pricePiasters, r.notes || '', r.source || 'online', r.status,
          r.depositRequiredPiasters || 0, r.depositMethod || '', r.depositReference || '', r.depositProofPath || '',
          r.depositStatus || 'none', r.depositVerifiedBy ?? null, r.depositVerifiedAt || '',
          r.startedAt || '', r.startedAtMin ?? null, r.completedAt || '', r.cancelledAt || '',
          r.cancelReason || '', r.rescheduledCount || 0, r.createdAt || nowIso,
        );
        sqlite.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').run(r.id);
        const insSvc = sqlite.prepare(
          'INSERT INTO appointment_services (appointment_id, service_id, service_name, duration_min, price_piasters, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
        );
        const svcs = Array.isArray(r.services) && r.services.length
          ? r.services
          : [{ serviceId: r.serviceId, serviceName: 'خدمة', durationMin: r.duration, pricePiasters: r.pricePiasters }];
        svcs.forEach((s, idx) => insSvc.run(r.id, s.serviceId, s.serviceName || 'خدمة', s.durationMin, s.pricePiasters, idx));
      },
      (id) => sqlite.prepare('DELETE FROM appointments WHERE id = ?').run(id),
    );

    syncById(
      before.queueEntries,
      after.queueEntries,
      (r) => {
        sqlite.prepare(`
          INSERT INTO queue_entries (
            id, ticket_code, daily_number, business_date, customer_user_id, customer_name, phone,
            barber_id, requested_any, duration_min, price_piasters, source, status, notes,
            joined_at_min, called_at, started_at, started_at_min, completed_at, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            ticket_code = excluded.ticket_code,
            daily_number = excluded.daily_number,
            business_date = excluded.business_date,
            customer_user_id = excluded.customer_user_id,
            customer_name = excluded.customer_name,
            phone = excluded.phone,
            barber_id = excluded.barber_id,
            requested_any = excluded.requested_any,
            duration_min = excluded.duration_min,
            price_piasters = excluded.price_piasters,
            source = excluded.source,
            status = excluded.status,
            notes = excluded.notes,
            joined_at_min = excluded.joined_at_min,
            called_at = excluded.called_at,
            started_at = excluded.started_at,
            started_at_min = excluded.started_at_min,
            completed_at = excluded.completed_at
        `).run(
          r.id, r.ticketCode, r.dailyNumber, r.businessDate, r.customerUserId ?? null, r.customerName, r.phone || '',
          r.barberId, r.requestedAny ? 1 : 0, r.duration, r.pricePiasters, r.source || 'reception', r.status,
          r.notes || '', r.joinedAtMin, r.calledAt || '', r.startedAt || '', r.startedAtMin ?? null,
          r.completedAt || '', r.createdAt || nowIso,
        );
        sqlite.prepare('DELETE FROM queue_entry_services WHERE queue_entry_id = ?').run(r.id);
        const insQSvc = sqlite.prepare(
          'INSERT INTO queue_entry_services (queue_entry_id, service_id, service_name, duration_min, price_piasters, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
        );
        (r.services || []).forEach((s, idx) => insQSvc.run(r.id, s.serviceId, s.serviceName || 'خدمة', s.durationMin, s.pricePiasters, idx));
      },
      (id) => sqlite.prepare('DELETE FROM queue_entries WHERE id = ?').run(id),
    );

    syncById(
      before.waitlistEntries,
      after.waitlistEntries,
      (r) => sqlite.prepare(`
        INSERT INTO waitlist_entries (
          id, customer_user_id, customer_name, phone, barber_id, date, service_ids_json,
          duration_min, preferred_period, status, notified_at, notes, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          notified_at = excluded.notified_at,
          notes = excluded.notes
      `).run(
        r.id, r.customerUserId ?? null, r.customerName, r.phone, r.barberId ?? null, r.date,
        JSON.stringify(r.serviceIds || []), r.durationMin, r.preferredPeriod || 'any',
        r.status, r.notifiedAt || '', r.notes || '', r.createdAt || nowIso,
      ),
      (id) => sqlite.prepare('DELETE FROM waitlist_entries WHERE id = ?').run(id),
    );

    syncById(
      before.notifications,
      after.notifications,
      (r) => sqlite.prepare(`
        INSERT INTO notifications (id, target_role, target_user_id, kind, title, body, meta_json, is_read, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          is_read = excluded.is_read
      `).run(
        r.id, r.targetRole, r.targetUserId ?? null, r.kind, r.title, r.body,
        JSON.stringify(r.meta || {}), r.isRead ? 1 : 0, r.createdAt || nowIso,
      ),
      (id) => sqlite.prepare('DELETE FROM notifications WHERE id = ?').run(id),
    );

    syncById(
      before.requests,
      after.requests,
      (r) => sqlite.prepare(`
        INSERT INTO requests (id, code, customer_user_id, customer_name, phone, barber_id, service_id, date, start_min, details, offered_price_piasters, photo_path, status, reply_note, appointment_id, booking_code, created_at, pay_method, pay_reference)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          code = excluded.code,
          customer_user_id = excluded.customer_user_id,
          customer_name = excluded.customer_name,
          phone = excluded.phone,
          barber_id = excluded.barber_id,
          service_id = excluded.service_id,
          date = excluded.date,
          start_min = excluded.start_min,
          details = excluded.details,
          offered_price_piasters = excluded.offered_price_piasters,
          photo_path = excluded.photo_path,
          status = excluded.status,
          reply_note = excluded.reply_note,
          appointment_id = excluded.appointment_id,
          booking_code = excluded.booking_code
      `).run(r.id, r.code, r.customerUserId ?? null, r.name, r.phone, r.barberId, r.serviceId, r.date, r.start, r.details, r.pricePiasters, r.photo || '', r.status, r.replyNote || '', r.appointmentId ?? null, r.bookingCode || '', r.createdAt || nowIso, r.payMethod || '', r.payReference || ''),
      (id) => sqlite.prepare('DELETE FROM requests WHERE id = ?').run(id),
    );

    syncById(
      before.products,
      after.products,
      (r) => sqlite.prepare(`
        INSERT INTO products (id, name, price_piasters, cost_piasters, stock, min_stock, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          price_piasters = excluded.price_piasters,
          cost_piasters = excluded.cost_piasters,
          stock = excluded.stock,
          min_stock = excluded.min_stock,
          is_active = excluded.is_active
      `).run(r.id, r.name, r.pricePiasters, r.costPiasters, r.stock, r.minStock ?? 3, r.isActive === false ? 0 : 1),
      (id) => sqlite.prepare('DELETE FROM products WHERE id = ?').run(id),
    );

    syncById(
      before.stockMovements,
      after.stockMovements,
      (r) => sqlite.prepare(`
        INSERT INTO stock_movements (
          id, product_id, movement_type, qty_delta, unit_cost_piasters, total_cost_piasters,
          supplier, note, ref_type, ref_id, idempotency_key, created_by, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          note = excluded.note
      `).run(
        r.id, r.productId, r.movementType, r.qtyDelta, r.unitCostPiasters || 0, r.totalCostPiasters || 0,
        r.supplier || '', r.note || '', r.refType || '', r.refId ?? null, r.idempotencyKey || null,
        r.createdBy ?? null, r.createdAt || nowIso,
      ),
      (id) => sqlite.prepare('DELETE FROM stock_movements WHERE id = ?').run(id),
    );

    syncById(
      before.sales,
      after.sales,
      (r) => {
        sqlite.prepare(`
          INSERT INTO sales (
            id, date, appointment_id, queue_entry_id, barber_id, customer_user_id, customer_name, phone,
            subtotal_piasters, discount_piasters, loyalty_discount_piasters, deposit_applied_piasters,
            total_piasters, tip_piasters, payment, idempotency_key, created_by, created_at,
            is_voided, void_reason, voided_by, voided_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            date = excluded.date,
            appointment_id = excluded.appointment_id,
            queue_entry_id = excluded.queue_entry_id,
            barber_id = excluded.barber_id,
            customer_user_id = excluded.customer_user_id,
            customer_name = excluded.customer_name,
            phone = excluded.phone,
            subtotal_piasters = excluded.subtotal_piasters,
            discount_piasters = excluded.discount_piasters,
            loyalty_discount_piasters = excluded.loyalty_discount_piasters,
            deposit_applied_piasters = excluded.deposit_applied_piasters,
            total_piasters = excluded.total_piasters,
            tip_piasters = excluded.tip_piasters,
            payment = excluded.payment,
            is_voided = excluded.is_voided,
            void_reason = excluded.void_reason,
            voided_by = excluded.voided_by,
            voided_at = excluded.voided_at
        `).run(
          r.id, r.date, r.appointmentId ?? null, r.queueEntryId ?? null, r.barberId,
          r.customerUserId ?? null, r.customerName || '', r.phone || '',
          r.subtotalPiasters || 0, r.discountPiasters || 0, r.loyaltyDiscountPiasters || 0,
          r.depositAppliedPiasters || 0, r.totalPiasters, r.tipPiasters || 0, r.payment,
          r.idempotencyKey || null, r.createdBy ?? null, r.createdAt || nowIso,
          r.isVoided ? 1 : 0, r.voidReason || '', r.voidedBy ?? null, r.voidedAt || '',
        );
        sqlite.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(r.id);
        const itemInsert = sqlite.prepare(
          'INSERT INTO sale_items (sale_id, item_type, item_id, item_name, qty, unit_price_piasters, unit_cost_piasters) VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (const l of r.lines) {
          itemInsert.run(r.id, l.type, l.id, l.name, l.qty, l.pricePiasters, l.costPiasters || 0);
        }
        sqlite.prepare('DELETE FROM sale_payments WHERE sale_id = ?').run(r.id);
        const payInsert = sqlite.prepare(
          'INSERT INTO sale_payments (sale_id, method, amount_piasters, reference) VALUES (?, ?, ?, ?)',
        );
        for (const p of (r.payments || [])) {
          payInsert.run(r.id, p.method, p.amountPiasters, p.reference || '');
        }
      },
      (id) => sqlite.prepare('DELETE FROM sales WHERE id = ?').run(id),
    );

    syncById(
      before.expenses,
      after.expenses,
      (r) => sqlite.prepare(`
        INSERT INTO expenses (
          id, date, category, title, amount_piasters, paid_from_drawer, idempotency_key,
          created_by, created_at, is_voided, void_reason, voided_by, voided_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          date = excluded.date,
          category = excluded.category,
          title = excluded.title,
          amount_piasters = excluded.amount_piasters,
          paid_from_drawer = excluded.paid_from_drawer,
          is_voided = excluded.is_voided,
          void_reason = excluded.void_reason,
          voided_by = excluded.voided_by,
          voided_at = excluded.voided_at
      `).run(
        r.id, r.date, r.category || 'عام', r.title, r.amountPiasters,
        r.paidFromDrawer === false ? 0 : 1, r.idempotencyKey || null,
        r.createdBy ?? null, r.createdAt || nowIso,
        r.isVoided ? 1 : 0, r.voidReason || '', r.voidedBy ?? null, r.voidedAt || '',
      ),
      (id) => sqlite.prepare('DELETE FROM expenses WHERE id = ?').run(id),
    );

    syncById(
      before.barberLedger,
      after.barberLedger,
      (r) => sqlite.prepare(`
        INSERT INTO barber_ledger (
          id, barber_id, date, entry_type, amount_piasters, paid_from_drawer, note,
          idempotency_key, created_by, created_at, is_voided, void_reason, voided_by, voided_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          is_voided = excluded.is_voided,
          void_reason = excluded.void_reason,
          voided_by = excluded.voided_by,
          voided_at = excluded.voided_at
      `).run(
        r.id, r.barberId, r.date, r.entryType, r.amountPiasters,
        r.paidFromDrawer === false ? 0 : 1, r.note || '', r.idempotencyKey || null,
        r.createdBy ?? null, r.createdAt || nowIso,
        r.isVoided ? 1 : 0, r.voidReason || '', r.voidedBy ?? null, r.voidedAt || '',
      ),
      (id) => sqlite.prepare('DELETE FROM barber_ledger WHERE id = ?').run(id),
    );

    syncById(
      before.cashDrawers,
      after.cashDrawers,
      (r) => sqlite.prepare(`
        INSERT INTO cash_drawers (
          id, business_date, status, opening_balance_piasters, expected_cash_piasters,
          actual_cash_piasters, variance_piasters, cash_sales_piasters, card_sales_piasters,
          wallet_sales_piasters, cash_expenses_piasters, cash_ledger_out_piasters,
          notes, opened_by, opened_by_name, opened_at, closed_by, closed_by_name, closed_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          expected_cash_piasters = excluded.expected_cash_piasters,
          actual_cash_piasters = excluded.actual_cash_piasters,
          variance_piasters = excluded.variance_piasters,
          cash_sales_piasters = excluded.cash_sales_piasters,
          card_sales_piasters = excluded.card_sales_piasters,
          wallet_sales_piasters = excluded.wallet_sales_piasters,
          cash_expenses_piasters = excluded.cash_expenses_piasters,
          cash_ledger_out_piasters = excluded.cash_ledger_out_piasters,
          notes = excluded.notes,
          closed_by = excluded.closed_by,
          closed_by_name = excluded.closed_by_name,
          closed_at = excluded.closed_at
      `).run(
        r.id, r.businessDate, r.status, r.openingBalancePiasters, r.expectedCashPiasters,
        r.actualCashPiasters ?? null, r.variancePiasters || 0, r.cashSalesPiasters || 0,
        r.cardSalesPiasters || 0, r.walletSalesPiasters || 0, r.cashExpensesPiasters || 0,
        r.cashLedgerOutPiasters || 0, r.notes || '', r.openedBy ?? null, r.openedByName || '',
        r.openedAt || nowIso, r.closedBy ?? null, r.closedByName || '', r.closedAt || '',
      ),
      (id) => sqlite.prepare('DELETE FROM cash_drawers WHERE id = ?').run(id),
    );

    syncById(
      before.reviews,
      after.reviews,
      (r) => sqlite.prepare(`
        INSERT INTO reviews (
          id, appointment_id, queue_entry_id, barber_id, customer_user_id,
          customer_phone, customer_name, rating, comment, is_visible, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          rating = excluded.rating,
          comment = excluded.comment,
          is_visible = excluded.is_visible
      `).run(
        r.id, r.appointmentId ?? null, r.queueEntryId ?? null, r.barberId,
        r.customerUserId ?? null, r.customerPhone || '', r.customerName || '',
        r.rating, r.comment || '', r.isVisible === false ? 0 : 1, r.createdAt || nowIso,
      ),
      (id) => sqlite.prepare('DELETE FROM reviews WHERE id = ?').run(id),
    );

    syncById(
      before.barberPhotos,
      after.barberPhotos,
      (r) => sqlite.prepare(`
        INSERT INTO barber_photos (
          id, barber_id, photo_path, caption, status, uploaded_by, reviewed_by,
          review_note, created_at, reviewed_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          caption = excluded.caption,
          status = excluded.status,
          reviewed_by = excluded.reviewed_by,
          review_note = excluded.review_note,
          reviewed_at = excluded.reviewed_at
      `).run(
        r.id, r.barberId, r.photoPath, r.caption || '', r.status || 'pending',
        r.uploadedBy ?? null, r.reviewedBy ?? null, r.reviewNote || '',
        r.createdAt || nowIso, r.reviewedAt || '',
      ),
      (id) => sqlite.prepare('DELETE FROM barber_photos WHERE id = ?').run(id),
    );
  }

  function mutate(change) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const state = loadState(); // writes always use fresh data
      const before = structuredClone(state);
      const result = change(state);
      if (!result || !result.ok) {
        sqlite.exec('ROLLBACK');
        return result;
      }
      writeState(before, state);
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  /**
   * Run first-time Setup Wizard atomically. Fails once setup is completed.
   */
  function completeSetup(payload) {
    if (isSetupCompleted()) return validation.fail('SETUP_ALREADY_DONE');

    const salonInput = payload?.salon || {};
    const adminInput = payload?.admin || {};
    const servicesInput = Array.isArray(payload?.services) ? payload.services : [];
    const barbersInput = Array.isArray(payload?.barbers) ? payload.barbers : [];
    const hoursInput = Array.isArray(payload?.workingHours) ? payload.workingHours : [];

    const salonName = validation.cleanName(salonInput.name);
    const salonAbout = String(salonInput.about || '').trim().slice(0, 200);
    const salonAddress = String(salonInput.address || '').trim().slice(0, 140);
    const salonPhone = validation.normalizePhone(salonInput.phone || '');
    const slotStep = Number(salonInput.slotStep) || 15;
    const maxDaysAhead = Number(salonInput.maxDaysAhead) || 14;
    const maxOpenBookings = Number(salonInput.maxOpenBookingsPerPhone) || 2;

    if (salonName.length < 2 || salonAddress.length < 3) return validation.fail('SALON_INFO');
    if (salonPhone && !validation.isValidPhone(salonPhone)) return validation.fail('PHONE');
    if (![5, 10, 15, 30].includes(slotStep) || !Number.isInteger(maxDaysAhead) || maxDaysAhead < 1 || maxDaysAhead > 60) {
      return validation.fail('NUMBER');
    }
    if (!Number.isInteger(maxOpenBookings) || maxOpenBookings < 1 || maxOpenBookings > 10) {
      return validation.fail('NUMBER');
    }

    const adminUsername = String(adminInput.username || '').trim().toLowerCase();
    const adminDisplay = validation.cleanName(adminInput.displayName || '');
    const adminPassword = String(adminInput.password || '');
    const adminPhone = validation.normalizePhone(adminInput.phone || '');
    const alsoBarber = Boolean(adminInput.alsoBarber);
    const adminSpecialty = validation.cleanName(adminInput.barberSpecialty || '').slice(0, 60);

    if (!auth.isValidUsername(adminUsername)) return validation.fail('USERNAME');
    if (adminDisplay.length < 2 || adminDisplay.length > 40) return validation.fail('ITEM_NAME');
    if (!auth.isValidPassword(adminPassword)) return validation.fail('PASSWORD');
    if (adminPhone && !validation.isValidPhone(adminPhone)) return validation.fail('PHONE');

    if (!servicesInput.length) return validation.fail('SETUP_SERVICES');
    const tempDb = { services: [], barbers: [], workingHours: [] };
    for (const s of servicesInput) {
      const res = admin.saveService(tempDb, {
        name: s.name,
        durationMin: s.durationMin,
        pricePiasters: s.pricePiasters,
        isActive: true,
      });
      if (!res.ok) return res;
    }

    for (const b of barbersInput) {
      if (!validation.cleanName(b.name || '')) continue;
      const res = admin.saveBarber(tempDb, {
        name: b.name,
        specialty: b.specialty || '',
        isActive: true,
      });
      if (!res.ok) return res;
    }

    let adminBarberId = null;
    if (alsoBarber) {
      const existingSameName = tempDb.barbers.find((b) => b.name === adminDisplay);
      if (existingSameName) {
        adminBarberId = existingSameName.id;
      } else {
        const res = admin.saveBarber(tempDb, {
          name: adminDisplay,
          specialty: adminSpecialty,
          isActive: true,
        });
        if (!res.ok) return res;
        adminBarberId = res.barber.id;
      }
    }

    if (!tempDb.barbers.length) return validation.fail('SETUP_BARBERS');

    const hoursRes = admin.saveHours(tempDb, hoursInput);
    if (!hoursRes.ok) return hoursRes;

    const now = nowFn();
    const nowIso = now.toISOString();
    const token = auth.newSessionToken();
    const expiresAt = new Date(now.getTime() + config.SESSION_TTL_DAYS * 86400 * 1000).toISOString();

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (isSetupCompleted()) {
        sqlite.exec('ROLLBACK');
        return validation.fail('SETUP_ALREADY_DONE');
      }

      sqlite.prepare(`
        UPDATE settings
        SET setup_completed = 1, name = ?, about = ?, address = ?, phone = ?, slot_step = ?, max_days_ahead = ?, buffer_min = 0, max_open_bookings_per_phone = ?
        WHERE id = 1
      `).run(salonName, salonAbout, salonAddress, salonPhone, slotStep, maxDaysAhead, maxOpenBookings);

      const insBarber = sqlite.prepare('INSERT INTO barbers (id, name, specialty, is_active) VALUES (?, ?, ?, 1)');
      for (const b of tempDb.barbers) insBarber.run(b.id, b.name, b.specialty);

      const insService = sqlite.prepare('INSERT INTO services (id, name, duration_min, price_piasters, is_active) VALUES (?, ?, ?, ?, 1)');
      for (const s of tempDb.services) insService.run(s.id, s.name, s.durationMin, s.pricePiasters);

      const insHour = sqlite.prepare(`
        INSERT INTO working_hours (weekday, is_closed, open_min, close_min) VALUES (?, ?, ?, ?)
        ON CONFLICT(weekday) DO UPDATE SET is_closed = excluded.is_closed, open_min = excluded.open_min, close_min = excluded.close_min
      `);
      tempDb.workingHours.forEach((h, d) => insHour.run(d, h.isClosed ? 1 : 0, h.open, h.close));

      const userInfo = sqlite.prepare(`
        INSERT INTO users (username, phone, display_name, role, barber_id, approval_status, password_hash, is_default_password, is_active, created_at)
        VALUES (?, ?, ?, 'admin', ?, 'approved', ?, 0, 1, ?)
      `).run(adminUsername, adminPhone || null, adminDisplay, adminBarberId, auth.hashPassword(adminPassword), nowIso);

      const userId = Number(userInfo.lastInsertRowid);
      sqlite.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
        auth.hashToken(token),
        userId,
        expiresAt,
        nowIso,
      );

      sqlite.exec('COMMIT');
      return {
        ok: true,
        token,
        user: {
          id: userId,
          username: adminUsername,
          phone: adminPhone || null,
          displayName: adminDisplay,
          role: 'admin',
          barberId: adminBarberId,
          isDefaultPassword: false,
        },
      };
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function publicState(now = nowFn()) {
    const state = readState();
    const minDate = booking.currentBusinessDate(state, now);
    const today = time.toDateKey(now);
    const limit = time.addDays(today, booking.maxDaysOf(state));
    const busySlots = state.appointments
      .filter((a) => a.status !== 'cancelled' && a.status !== 'no_show' && a.date >= minDate && a.date <= limit)
      .map((a) => ({
        barberId: a.barberId,
        date: a.date,
        start: a.start,
        duration: a.duration,
        status: a.status,
        startedAtMin: a.startedAtMin ?? null,
      }));
    const activeQueueSlots = state.queueEntries
      .filter((q) => q.businessDate === minDate && queue.ACTIVE_QUEUE_STATUSES.has(q.status))
      .map((q) => ({
        id: q.id,
        dailyNumber: q.dailyNumber,
        barberId: q.barberId,
        businessDate: q.businessDate,
        duration: q.duration,
        status: q.status,
        joinedAtMin: q.joinedAtMin,
        startedAtMin: q.startedAtMin ?? null,
      }));
    const publicReviews = state.reviews
      .filter((r) => r.isVisible !== false)
      .sort((a, b) => b.id - a.id)
      .map((r) => ({
        id: r.id,
        barberId: r.barberId,
        customerName: r.customerName,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
      }));
    const publicPhotos = state.barberPhotos
      .filter((p) => p.status === 'approved')
      .sort((a, b) => b.id - a.id)
      .map((p) => ({
        id: p.id,
        barberId: p.barberId,
        photoPath: p.photoPath,
        caption: p.caption,
        createdAt: p.createdAt,
      }));
    return {
      setupCompleted: state.setupCompleted,
      salon: state.salon,
      barbers: state.barbers,
      services: state.services,
      barberServices: state.barberServices,
      workingHours: state.workingHours,
      barberWorkingHours: state.barberWorkingHours,
      barberBreaks: state.barberBreaks,
      daysOff: state.daysOff,
      appointments: busySlots,
      queueEntries: activeQueueSlots,
      barberRatings: retention.barberRatingsSummary(state.reviews),
      reviews: publicReviews,
      barberPhotos: publicPhotos,
    };
  }

  function listUsers() {
    return sqlite.prepare(`
      SELECT id, username, phone, display_name, role, barber_id, favorite_barber_id,
             pending_specialty, approval_status, is_default_password, must_change_password,
             is_active, disabled_reason, disabled_at, reviewed_by, reviewed_at, created_at
      FROM users ORDER BY id
    `).all().map((u) => ({
      id: u.id,
      username: u.username,
      phone: u.phone || '',
      displayName: u.display_name,
      role: u.role,
      barberId: u.barber_id,
      favoriteBarberId: u.favorite_barber_id ?? null,
      pendingSpecialty: u.pending_specialty || '',
      approvalStatus: u.approval_status,
      isDefaultPassword: Boolean(u.is_default_password),
      mustChangePassword: Boolean(u.must_change_password),
      isActive: Boolean(u.is_active),
      disabledReason: u.disabled_reason || '',
      disabledAt: u.disabled_at || '',
      reviewedBy: u.reviewed_by ?? null,
      reviewedAt: u.reviewed_at || '',
      createdAt: u.created_at,
    }));
  }

  function listAuditLogs(limit = 100) {
    return sqlite.prepare(`
      SELECT id, actor_user_id, actor_name, actor_role, action, entity_type, entity_id, reason, before_json, after_json, created_at
      FROM audit_logs ORDER BY id DESC LIMIT ?
    `).all(Number(limit) || 100).map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id ?? null,
      actorName: r.actor_name,
      actorRole: r.actor_role,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id ?? null,
      reason: r.reason || '',
      before: JSON.parse(r.before_json || '{}'),
      after: JSON.parse(r.after_json || '{}'),
      createdAt: r.created_at,
    }));
  }

  function recordAuditLog({ actor, action, entityType, entityId = null, reason = '', before = {}, after = {} }) {
    const actorExists = actor?.id
      ? Boolean(sqlite.prepare('SELECT 1 FROM users WHERE id = ?').get(actor.id))
      : false;
    sqlite.prepare(`
      INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, action, entity_type, entity_id, reason, before_json, after_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      actorExists ? actor.id : null,
      actor?.displayName || 'النظام',
      actor?.role || 'system',
      action,
      entityType,
      entityId,
      String(reason || '').slice(0, 250),
      JSON.stringify(before),
      JSON.stringify(after),
      nowFn().toISOString(),
    );
  }

  function mapPublicUser(row) {
    return {
      id: row.id,
      username: row.username,
      phone: row.phone || null,
      displayName: row.display_name,
      role: row.role,
      barberId: row.barber_id ?? null,
      favoriteBarberId: row.favorite_barber_id ?? null,
      approvalStatus: row.approval_status,
      isDefaultPassword: Boolean(row.is_default_password),
      mustChangePassword: Boolean(row.must_change_password),
    };
  }

  function authenticateUser(identifier, password) {
    const raw = String(identifier || '').trim();
    const cleanUser = raw.toLowerCase();
    const cleanPhone = validation.normalizePhone(raw);
    const row = validation.isValidPhone(cleanPhone)
      ? sqlite.prepare('SELECT * FROM users WHERE phone = ? OR lower(username) = ?').get(cleanPhone, cleanUser)
      : sqlite.prepare('SELECT * FROM users WHERE lower(username) = ?').get(cleanUser);

    if (!row || !auth.verifyPassword(password, row.password_hash)) return { ok: false, error: 'BAD_CREDENTIALS' };
    if (row.approval_status === 'pending') return { ok: false, error: 'ACCOUNT_PENDING' };
    if (row.approval_status === 'rejected') return { ok: false, error: 'ACCOUNT_REJECTED' };
    if (!row.is_active) return { ok: false, error: 'ACCOUNT_DISABLED' };

    const token = auth.newSessionToken();
    const now = nowFn();
    const expiresAt = new Date(now.getTime() + config.SESSION_TTL_DAYS * 86400 * 1000).toISOString();
    sqlite.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
      auth.hashToken(token),
      row.id,
      expiresAt,
      now.toISOString(),
    );

    return {
      ok: true,
      token,
      user: mapPublicUser(row),
    };
  }

  function getSessionUser(token) {
    if (!token) return null;
    const tokenHash = auth.hashToken(token);
    const row = sqlite.prepare(`
      SELECT u.id, u.username, u.phone, u.display_name, u.role, u.barber_id, u.favorite_barber_id,
             u.approval_status, u.is_default_password, u.must_change_password, u.is_active, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    if (!row.is_active || row.approval_status !== 'approved' || row.expires_at <= nowFn().toISOString()) {
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return mapPublicUser(row);
  }

  function deleteSession(token) {
    if (!token) return;
    sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(auth.hashToken(token));
  }

  function changePassword(userId, currentPassword, newPassword) {
    const row = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!row) return { ok: false, error: 'NOT_FOUND' };
    if (!auth.verifyPassword(currentPassword, row.password_hash)) return { ok: false, error: 'WRONG_PASSWORD' };
    if (!auth.isValidPassword(newPassword)) return { ok: false, error: 'PASSWORD' };
    sqlite.prepare('UPDATE users SET password_hash = ?, is_default_password = 0, must_change_password = 0 WHERE id = ?').run(
      auth.hashPassword(newPassword),
      userId,
    );
    return { ok: true };
  }

  function registerCustomer({ name, phone, password }) {
    if (!validation.isValidName(name)) return validation.fail('NAME');
    if (!validation.isValidPhone(phone)) return validation.fail('PHONE');
    if (!auth.isValidPassword(password)) return validation.fail('PASSWORD');

    const cleanName = validation.cleanName(name);
    const cleanPhone = validation.normalizePhone(phone);
    const existingPhone = sqlite.prepare('SELECT id FROM users WHERE phone = ?').get(cleanPhone);
    if (existingPhone) return validation.fail('PHONE_EXISTS');

    const username = `c_${cleanPhone}`;
    const existingUser = sqlite.prepare('SELECT id FROM users WHERE lower(username) = ?').get(username);
    if (existingUser) return validation.fail('PHONE_EXISTS');

    const now = nowFn();
    const nowIso = now.toISOString();
    const token = auth.newSessionToken();
    const expiresAt = new Date(now.getTime() + config.SESSION_TTL_DAYS * 86400 * 1000).toISOString();

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const info = sqlite.prepare(`
        INSERT INTO users (username, phone, display_name, role, barber_id, approval_status, password_hash, is_default_password, must_change_password, is_active, created_at)
        VALUES (?, ?, ?, 'customer', NULL, 'approved', ?, 0, 0, 1, ?)
      `).run(username, cleanPhone, cleanName, auth.hashPassword(password), nowIso);
      const userId = Number(info.lastInsertRowid);

      sqlite.prepare(`
        INSERT INTO customer_profiles (phone, name, user_id, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(phone) DO UPDATE SET
          name = CASE WHEN customer_profiles.name = '' THEN excluded.name ELSE customer_profiles.name END,
          user_id = excluded.user_id,
          updated_at = excluded.updated_at
      `).run(cleanPhone, cleanName, userId, nowIso);

      sqlite.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
        auth.hashToken(token),
        userId,
        expiresAt,
        nowIso,
      );
      sqlite.exec('COMMIT');

      const row = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      return { ok: true, token, user: mapPublicUser(row) };
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function registerBarber({ displayName, username, phone = '', specialty = '', password }) {
    const cleanDisplay = validation.cleanName(displayName);
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanPhone = validation.normalizePhone(phone || '');
    const cleanSpec = validation.cleanName(specialty || '').slice(0, 60);

    if (cleanDisplay.length < 2 || cleanDisplay.length > 40) return validation.fail('ITEM_NAME');
    if (!auth.isValidUsername(cleanUsername)) return validation.fail('USERNAME');
    if (cleanPhone && !validation.isValidPhone(cleanPhone)) return validation.fail('PHONE');
    if (!auth.isValidPassword(password)) return validation.fail('PASSWORD');

    const dupUser = sqlite.prepare('SELECT id FROM users WHERE lower(username) = ?').get(cleanUsername);
    if (dupUser) return validation.fail('USERNAME_EXISTS');
    if (cleanPhone) {
      const dupPhone = sqlite.prepare('SELECT id FROM users WHERE phone = ?').get(cleanPhone);
      if (dupPhone) return validation.fail('PHONE_EXISTS');
    }

    const nowIso = nowFn().toISOString();
    const info = sqlite.prepare(`
      INSERT INTO users (username, phone, display_name, role, barber_id, pending_specialty, approval_status, password_hash, is_default_password, must_change_password, is_active, created_at)
      VALUES (?, ?, ?, 'barber', NULL, ?, 'pending', ?, 0, 0, 1, ?)
    `).run(cleanUsername, cleanPhone || null, cleanDisplay, cleanSpec, auth.hashPassword(password), nowIso);

    return {
      ok: true,
      user: {
        id: Number(info.lastInsertRowid),
        username: cleanUsername,
        phone: cleanPhone || null,
        displayName: cleanDisplay,
        role: 'barber',
        pendingSpecialty: cleanSpec,
        approvalStatus: 'pending',
      },
    };
  }

  function reviewBarberRegistration(adminUser, targetUserId, { approve, barberId = null, barberName = '' }) {
    const target = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(Number(targetUserId));
    if (!target) return validation.fail('NOT_FOUND');
    if (target.role !== 'barber' || target.approval_status !== 'pending') return validation.fail('APPROVAL_DONE');

    const nowIso = nowFn().toISOString();
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (approve) {
        let resolvedBarberId = barberId ? Number(barberId) : null;
        if (resolvedBarberId) {
          const exists = sqlite.prepare('SELECT id FROM barbers WHERE id = ?').get(resolvedBarberId);
          if (!exists) {
            sqlite.exec('ROLLBACK');
            return validation.fail('BARBER');
          }
        } else {
          const wantedName = validation.cleanName(barberName || target.display_name);
          if (wantedName.length < 2 || wantedName.length > 40) {
            sqlite.exec('ROLLBACK');
            return validation.fail('ITEM_NAME');
          }
          const dupBarber = sqlite.prepare('SELECT id FROM barbers WHERE name = ?').get(wantedName);
          if (dupBarber) {
            sqlite.exec('ROLLBACK');
            return validation.fail('DUPLICATE');
          }
          const maxRow = sqlite.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM barbers').get();
          resolvedBarberId = maxRow.next_id;
          sqlite.prepare('INSERT INTO barbers (id, name, specialty, is_active) VALUES (?, ?, ?, 1)').run(
            resolvedBarberId,
            wantedName,
            target.pending_specialty || '',
          );
        }

        sqlite.prepare(`
          UPDATE users
          SET approval_status = 'approved', barber_id = ?, reviewed_by = ?, reviewed_at = ?
          WHERE id = ?
        `).run(resolvedBarberId, adminUser.id, nowIso, target.id);

        recordAuditLog({
          actor: adminUser,
          action: 'BARBER_APPROVED',
          entityType: 'user',
          entityId: target.id,
          after: { approvalStatus: 'approved', barberId: resolvedBarberId },
        });
      } else {
        sqlite.prepare(`
          UPDATE users
          SET approval_status = 'rejected', is_active = 0, reviewed_by = ?, reviewed_at = ?
          WHERE id = ?
        `).run(adminUser.id, nowIso, target.id);

        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
        recordAuditLog({
          actor: adminUser,
          action: 'BARBER_REJECTED',
          entityType: 'user',
          entityId: target.id,
          after: { approvalStatus: 'rejected' },
        });
      }
      sqlite.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function resetUserPassword(adminUser, targetUserId, newTempPassword) {
    if (!auth.isValidPassword(newTempPassword)) return validation.fail('PASSWORD');
    const target = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(Number(targetUserId));
    if (!target) return validation.fail('NOT_FOUND');

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.prepare(`
        UPDATE users SET password_hash = ?, is_default_password = 0, must_change_password = 1 WHERE id = ?
      `).run(auth.hashPassword(newTempPassword), target.id);
      sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      recordAuditLog({
        actor: adminUser,
        action: 'PASSWORD_RESET',
        entityType: 'user',
        entityId: target.id,
        after: { mustChangePassword: true },
      });
      sqlite.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function toggleUserActive(adminUser, targetUserId, { isActive, reason = '' }) {
    const target = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(Number(targetUserId));
    if (!target) return validation.fail('NOT_FOUND');

    const activeFlag = Boolean(isActive);
    if (!activeFlag && target.id === adminUser.id) return validation.fail('CANNOT_DISABLE_SELF');
    if (target.role === 'admin' && target.is_active && !activeFlag) {
      const otherAdmins = sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?").get(target.id);
      if (otherAdmins.cnt === 0) return validation.fail('LAST_ADMIN');
    }

    const cleanReason = String(reason || '').trim().slice(0, 200);
    const nowIso = nowFn().toISOString();

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.prepare(`
        UPDATE users SET is_active = ?, disabled_reason = ?, disabled_at = ? WHERE id = ?
      `).run(activeFlag ? 1 : 0, activeFlag ? '' : cleanReason, activeFlag ? '' : nowIso, target.id);
      if (!activeFlag) {
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      }
      recordAuditLog({
        actor: adminUser,
        action: activeFlag ? 'USER_ENABLED' : 'USER_DISABLED',
        entityType: 'user',
        entityId: target.id,
        reason: cleanReason,
        before: { isActive: Boolean(target.is_active) },
        after: { isActive: activeFlag },
      });
      sqlite.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function getCustomerDashboard(user, now = nowFn()) {
    const state = readState();
    const userRow = sqlite.prepare('SELECT id, display_name, phone, favorite_barber_id, must_change_password FROM users WHERE id = ?').get(user.id);
    if (!userRow) return null;
    const profile = userRow.phone
      ? sqlite.prepare('SELECT no_show_count, late_cancel_count, loyalty_stamps FROM customer_profiles WHERE phone = ?').get(userRow.phone)
      : null;

    const myAppointments = state.appointments
      .filter((a) => a.customerUserId === user.id)
      .sort((a, b) => b.date.localeCompare(a.date) || b.start - a.start)
      .map((a) => ({
        ...a,
        canCancel: booking.canCancel(a, now),
      }));

    const myRequests = state.requests
      .filter((r) => r.customerUserId === user.id)
      .reverse();

    const myApptIds = new Set(myAppointments.map((a) => a.id));
    const reviewByApptId = {};
    for (const rev of state.reviews) {
      if (rev.appointmentId && (myApptIds.has(rev.appointmentId) || rev.customerUserId === user.id)) {
        reviewByApptId[rev.appointmentId] = {
          id: rev.id,
          rating: rev.rating,
          comment: rev.comment,
          createdAt: rev.createdAt,
        };
      }
    }
    const loyaltyStamps = profile?.loyalty_stamps || 0;
    const loyaltyTarget = state.salon.loyaltyTargetVisits || 10;

    return {
      profile: {
        id: userRow.id,
        displayName: userRow.display_name,
        phone: userRow.phone || '',
        favoriteBarberId: userRow.favorite_barber_id ?? null,
        mustChangePassword: Boolean(userRow.must_change_password),
        noShowCount: profile?.no_show_count || 0,
        loyaltyStamps,
      },
      loyalty: {
        enabled: Boolean(state.salon.loyaltyEnabled),
        stamps: loyaltyStamps,
        targetVisits: loyaltyTarget,
        rewardType: state.salon.loyaltyRewardType || 'free_cheapest_service',
        rewardValue: state.salon.loyaltyRewardValue || 0,
        rewardReady: Boolean(state.salon.loyaltyEnabled) && loyaltyStamps >= loyaltyTarget,
      },
      salon: state.salon,
      barbers: state.barbers,
      services: state.services,
      appointments: myAppointments,
      reviewsByAppointmentId: reviewByApptId,
      requests: myRequests,
      stats: {
        totalVisits: myAppointments.filter((a) => a.status === 'done').length,
        upcomingCount: myAppointments.filter((a) => a.status === 'confirmed' && !booking.isPast(a.date, a.start, now)).length,
        cancelledCount: myAppointments.filter((a) => a.status === 'cancelled').length,
        noShowCount: myAppointments.filter((a) => a.status === 'no_show').length,
      },
    };
  }

  function updateCustomerProfile(userId, { displayName, favoriteBarberId = null }) {
    if (!validation.isValidName(displayName)) return validation.fail('NAME');
    const cleanName = validation.cleanName(displayName);
    let favId = favoriteBarberId ? Number(favoriteBarberId) : null;
    if (favId) {
      const barber = sqlite.prepare('SELECT id FROM barbers WHERE id = ? AND is_active = 1').get(favId);
      if (!barber) return validation.fail('BARBER');
    } else {
      favId = null;
    }

    const row = sqlite.prepare('SELECT phone FROM users WHERE id = ?').get(userId);
    if (!row) return validation.fail('NOT_FOUND');

    sqlite.prepare('UPDATE users SET display_name = ?, favorite_barber_id = ? WHERE id = ?').run(cleanName, favId, userId);
    if (row.phone) {
      sqlite.prepare('UPDATE customer_profiles SET name = ?, updated_at = ? WHERE phone = ?').run(cleanName, nowFn().toISOString(), row.phone);
    }
    return { ok: true };
  }

  function claimBookingToCustomer(user, { code, phone }) {
    const cleanCode = validation.toLatinDigits(code || '').trim();
    const cleanPhone = validation.normalizePhone(phone || '');
    if (!cleanCode) return { ok: false, error: 'CODE', message: 'اكتب رقم الحجز.' };
    if (!validation.isValidPhone(cleanPhone)) return validation.fail('PHONE');

    const appt = sqlite.prepare('SELECT id, code, phone, customer_user_id FROM appointments WHERE code = ? AND phone = ?').get(cleanCode, cleanPhone);
    if (!appt) return validation.fail('CLAIM_MISMATCH');
    if (appt.customer_user_id && appt.customer_user_id !== user.id) return validation.fail('ALREADY_CLAIMED');

    sqlite.prepare('UPDATE appointments SET customer_user_id = ? WHERE id = ?').run(user.id, appt.id);
    sqlite.prepare('UPDATE requests SET customer_user_id = ? WHERE booking_code = ? AND phone = ? AND customer_user_id IS NULL').run(user.id, cleanCode, cleanPhone);
    return { ok: true, appointmentId: appt.id };
  }

  function saveUserAccount({ id = null, username, displayName, role, barberId = null, password = '', isActive = true }) {
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanDisplay = validation.cleanName(displayName);
    if (!auth.isValidUsername(cleanUsername)) return { ok: false, error: 'USERNAME' };
    if (cleanDisplay.length < 2 || cleanDisplay.length > 40) return { ok: false, error: 'ITEM_NAME' };
    if (!['admin', 'barber', 'cashier'].includes(role)) return { ok: false, error: 'FORBIDDEN' };

    let resolvedBarberId = null;
    if (role === 'barber' || (role === 'admin' && barberId)) {
      resolvedBarberId = Number(barberId);
      const barberExists = sqlite.prepare('SELECT 1 FROM barbers WHERE id = ?').get(resolvedBarberId);
      if (!barberExists) return { ok: false, error: 'BARBER' };
    }

    const dup = sqlite.prepare('SELECT id FROM users WHERE lower(username) = ?').get(cleanUsername);
    if (dup && dup.id !== Number(id)) return { ok: false, error: 'DUPLICATE' };

    if (id) {
      const existing = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
      if (!existing) return { ok: false, error: 'NOT_FOUND' };
      const willBeAdmin = role === 'admin' && isActive;
      if (existing.role === 'admin' && existing.is_active && !willBeAdmin) {
        const otherAdmins = sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?").get(existing.id);
        if (otherAdmins.cnt === 0) return { ok: false, error: 'LAST_ADMIN' };
      }
      if (password && !auth.isValidPassword(password)) return { ok: false, error: 'PASSWORD' };
      const nextHash = password ? auth.hashPassword(password) : existing.password_hash;
      const nextDefault = password ? 0 : existing.is_default_password;
      const nextMustChange = password ? 0 : existing.must_change_password;
      sqlite.prepare(
        'UPDATE users SET username = ?, display_name = ?, role = ?, barber_id = ?, password_hash = ?, is_default_password = ?, must_change_password = ?, is_active = ? WHERE id = ?',
      ).run(cleanUsername, cleanDisplay, role, resolvedBarberId, nextHash, nextDefault, nextMustChange, isActive ? 1 : 0, existing.id);
      if (!isActive) sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      return { ok: true };
    }

    if (!auth.isValidPassword(password)) return { ok: false, error: 'PASSWORD' };
    sqlite.prepare(`
      INSERT INTO users (username, phone, display_name, role, barber_id, approval_status, password_hash, is_default_password, must_change_password, is_active, created_at)
      VALUES (?, NULL, ?, ?, ?, 'approved', ?, 0, 0, ?, ?)
    `).run(cleanUsername, cleanDisplay, role, resolvedBarberId, auth.hashPassword(password), isActive ? 1 : 0, nowFn().toISOString());
    return { ok: true };
  }

  return {
    sqlite,
    rateLimiter,
    isSetupCompleted,
    completeSetup,
    readState,
    mutate,
    publicState,
    listUsers,
    listAuditLogs,
    recordAuditLog,
    authenticateUser,
    getSessionUser,
    deleteSession,
    changePassword,
    registerCustomer,
    registerBarber,
    reviewBarberRegistration,
    resetUserPassword,
    toggleUserActive,
    getCustomerDashboard,
    updateCustomerProfile,
    claimBookingToCustomer,
    saveUserAccount,
    close: () => sqlite.close(),
  };
}

function syncById(beforeRows, afterRows, upsertStmt, deleteStmt) {
  const beforeMap = new Map(beforeRows.map((r) => [r.id, JSON.stringify(r)]));
  const afterIds = new Set();
  for (const row of afterRows) {
    afterIds.add(row.id);
    if (beforeMap.get(row.id) !== JSON.stringify(row)) {
      upsertStmt(row);
    }
  }
  for (const row of beforeRows) {
    if (!afterIds.has(row.id)) {
      deleteStmt(row.id);
    }
  }
}

module.exports = { createDatabase };
