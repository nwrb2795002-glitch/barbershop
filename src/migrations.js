const MIGRATIONS = [
  {
    version: 1,
    name: '001_foundation_and_piasters',
    up(sqlite) {
      const hasSettings = Boolean(
        sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get(),
      );

      if (!hasSettings) {
        sqlite.exec(`
          CREATE TABLE settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            setup_completed INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL DEFAULT '',
            about TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            slot_step INTEGER NOT NULL DEFAULT 15,
            max_days_ahead INTEGER NOT NULL DEFAULT 14,
            buffer_min INTEGER NOT NULL DEFAULT 0,
            max_open_bookings_per_phone INTEGER NOT NULL DEFAULT 2
          );

          CREATE TABLE barbers (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            specialty TEXT NOT NULL DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            phone TEXT UNIQUE,
            display_name TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'barber', 'customer')),
            barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
            approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
            password_hash TEXT NOT NULL,
            is_default_password INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
          );

          CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE TABLE rate_limits (
            scope_key TEXT PRIMARY KEY,
            hits INTEGER NOT NULL DEFAULT 0,
            window_start_ms INTEGER NOT NULL,
            blocked_until_ms INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE services (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            duration_min INTEGER NOT NULL,
            price_piasters INTEGER NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE working_hours (
            weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
            is_closed INTEGER NOT NULL DEFAULT 0,
            open_min INTEGER NOT NULL,
            close_min INTEGER NOT NULL
          );

          CREATE TABLE days_off (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            barber_id INTEGER REFERENCES barbers(id) ON DELETE CASCADE,
            reason TEXT NOT NULL DEFAULT ''
          );

          CREATE TABLE appointments (
            id INTEGER PRIMARY KEY,
            code TEXT NOT NULL UNIQUE,
            customer_name TEXT NOT NULL,
            phone TEXT NOT NULL,
            barber_id INTEGER NOT NULL REFERENCES barbers(id),
            service_id INTEGER NOT NULL REFERENCES services(id),
            date TEXT NOT NULL,
            start_min INTEGER NOT NULL,
            duration_min INTEGER NOT NULL,
            price_piasters INTEGER NOT NULL,
            notes TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'online',
            status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending_deposit', 'confirmed', 'in_progress', 'done', 'cancelled', 'no_show')),
            created_at TEXT NOT NULL
          );

          CREATE TABLE requests (
            id INTEGER PRIMARY KEY,
            code TEXT NOT NULL UNIQUE,
            customer_name TEXT NOT NULL,
            phone TEXT NOT NULL,
            barber_id INTEGER NOT NULL REFERENCES barbers(id),
            service_id INTEGER NOT NULL REFERENCES services(id),
            date TEXT NOT NULL,
            start_min INTEGER NOT NULL,
            details TEXT NOT NULL,
            offered_price_piasters INTEGER NOT NULL,
            photo_path TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
            reply_note TEXT NOT NULL DEFAULT '',
            appointment_id INTEGER REFERENCES appointments(id),
            booking_code TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          );

          CREATE TABLE products (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            price_piasters INTEGER NOT NULL,
            cost_piasters INTEGER NOT NULL,
            stock INTEGER NOT NULL,
            min_stock INTEGER NOT NULL DEFAULT 3,
            is_active INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE sales (
            id INTEGER PRIMARY KEY,
            date TEXT NOT NULL,
            appointment_id INTEGER UNIQUE REFERENCES appointments(id),
            barber_id INTEGER NOT NULL REFERENCES barbers(id),
            customer_name TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            discount_piasters INTEGER NOT NULL DEFAULT 0,
            total_piasters INTEGER NOT NULL,
            payment TEXT NOT NULL CHECK (payment IN ('cash', 'card', 'wallet')),
            created_at TEXT NOT NULL
          );

          CREATE TABLE sale_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
            item_type TEXT NOT NULL CHECK (item_type IN ('service', 'product')),
            item_id INTEGER NOT NULL,
            item_name TEXT NOT NULL,
            qty INTEGER NOT NULL,
            unit_price_piasters INTEGER NOT NULL,
            unit_cost_piasters INTEGER NOT NULL
          );

          CREATE TABLE expenses (
            id INTEGER PRIMARY KEY,
            date TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'عام',
            title TEXT NOT NULL,
            amount_piasters INTEGER NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE UNIQUE INDEX idx_days_off_salon ON days_off(date) WHERE barber_id IS NULL;
          CREATE UNIQUE INDEX idx_days_off_barber ON days_off(date, barber_id) WHERE barber_id IS NOT NULL;
          CREATE INDEX idx_appointments_date ON appointments(date);
          CREATE INDEX idx_appointments_code_phone ON appointments(code, phone);
          CREATE INDEX idx_appointments_phone_status ON appointments(phone, status);
          CREATE INDEX idx_requests_phone ON requests(phone);
          CREATE INDEX idx_sales_date ON sales(date);
          CREATE INDEX idx_expenses_date ON expenses(date);
        `);

        sqlite.prepare(`
          INSERT INTO settings (id, setup_completed, name, about, address, phone, slot_step, max_days_ahead, buffer_min, max_open_bookings_per_phone)
          VALUES (1, 0, '', '', '', '', 15, 14, 0, 2)
        `).run();
        return;
      }

      // Upgrade existing v0 prototype database without data loss.
      sqlite.exec(`
        CREATE TABLE settings_v1 (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          setup_completed INTEGER NOT NULL DEFAULT 1,
          name TEXT NOT NULL DEFAULT '',
          about TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          slot_step INTEGER NOT NULL DEFAULT 15,
          max_days_ahead INTEGER NOT NULL DEFAULT 14,
          buffer_min INTEGER NOT NULL DEFAULT 0,
          max_open_bookings_per_phone INTEGER NOT NULL DEFAULT 2
        );
        INSERT INTO settings_v1 (id, setup_completed, name, about, address, phone, slot_step, max_days_ahead, buffer_min, max_open_bookings_per_phone)
        SELECT id, 1, name, about, address, phone, slot_step, max_days_ahead, 0, 2 FROM settings;
        DROP TABLE settings;
        ALTER TABLE settings_v1 RENAME TO settings;

        CREATE TABLE users_v1 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          phone TEXT UNIQUE,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'barber', 'customer')),
          barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
          approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
          password_hash TEXT NOT NULL,
          is_default_password INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        INSERT INTO users_v1 (id, username, phone, display_name, role, barber_id, approval_status, password_hash, is_default_password, is_active, created_at)
        SELECT id, username, NULL, display_name, role, barber_id, 'approved', password_hash, is_default_password, is_active, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_v1 RENAME TO users;

        CREATE TABLE rate_limits (
          scope_key TEXT PRIMARY KEY,
          hits INTEGER NOT NULL DEFAULT 0,
          window_start_ms INTEGER NOT NULL,
          blocked_until_ms INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE services_v1 (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          duration_min INTEGER NOT NULL,
          price_piasters INTEGER NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO services_v1 (id, name, duration_min, price_piasters, is_active)
        SELECT id, name, duration_min, CAST(ROUND(price * 100) AS INTEGER), is_active FROM services;
        DROP TABLE services;
        ALTER TABLE services_v1 RENAME TO services;

        CREATE TABLE appointments_v1 (
          id INTEGER PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          customer_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          service_id INTEGER NOT NULL REFERENCES services(id),
          date TEXT NOT NULL,
          start_min INTEGER NOT NULL,
          duration_min INTEGER NOT NULL,
          price_piasters INTEGER NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'online',
          status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending_deposit', 'confirmed', 'in_progress', 'done', 'cancelled', 'no_show')),
          created_at TEXT NOT NULL
        );
        INSERT INTO appointments_v1 (id, code, customer_name, phone, barber_id, service_id, date, start_min, duration_min, price_piasters, notes, source, status, created_at)
        SELECT id, code, customer_name, phone, barber_id, service_id, date, start_min, duration_min, CAST(ROUND(price * 100) AS INTEGER), notes, source, status, created_at FROM appointments;
        DROP TABLE appointments;
        ALTER TABLE appointments_v1 RENAME TO appointments;

        CREATE TABLE requests_v1 (
          id INTEGER PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          customer_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          service_id INTEGER NOT NULL REFERENCES services(id),
          date TEXT NOT NULL,
          start_min INTEGER NOT NULL,
          details TEXT NOT NULL,
          offered_price_piasters INTEGER NOT NULL,
          photo_path TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
          reply_note TEXT NOT NULL DEFAULT '',
          appointment_id INTEGER REFERENCES appointments(id),
          booking_code TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        INSERT INTO requests_v1 (id, code, customer_name, phone, barber_id, service_id, date, start_min, details, offered_price_piasters, photo_path, status, reply_note, appointment_id, booking_code, created_at)
        SELECT id, code, customer_name, phone, barber_id, service_id, date, start_min, details, CAST(ROUND(offered_price * 100) AS INTEGER), photo_path, status, reply_note, appointment_id, booking_code, created_at FROM requests;
        DROP TABLE requests;
        ALTER TABLE requests_v1 RENAME TO requests;

        CREATE TABLE products_v1 (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          price_piasters INTEGER NOT NULL,
          cost_piasters INTEGER NOT NULL,
          stock INTEGER NOT NULL,
          min_stock INTEGER NOT NULL DEFAULT 3,
          is_active INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO products_v1 (id, name, price_piasters, cost_piasters, stock, min_stock, is_active)
        SELECT id, name, CAST(ROUND(price * 100) AS INTEGER), CAST(ROUND(cost * 100) AS INTEGER), stock, min_stock, is_active FROM products;
        DROP TABLE products;
        ALTER TABLE products_v1 RENAME TO products;

        CREATE TABLE sales_v1 (
          id INTEGER PRIMARY KEY,
          date TEXT NOT NULL,
          appointment_id INTEGER UNIQUE REFERENCES appointments(id),
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          customer_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          discount_piasters INTEGER NOT NULL DEFAULT 0,
          total_piasters INTEGER NOT NULL,
          payment TEXT NOT NULL CHECK (payment IN ('cash', 'card', 'wallet')),
          created_at TEXT NOT NULL
        );
        INSERT INTO sales_v1 (id, date, appointment_id, barber_id, customer_name, phone, discount_piasters, total_piasters, payment, created_at)
        SELECT id, date, appointment_id, barber_id, customer_name, phone, CAST(ROUND(discount * 100) AS INTEGER), CAST(ROUND(total * 100) AS INTEGER), payment, created_at FROM sales;
        DROP TABLE sales;
        ALTER TABLE sales_v1 RENAME TO sales;

        CREATE TABLE sale_items_v1 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
          item_type TEXT NOT NULL CHECK (item_type IN ('service', 'product')),
          item_id INTEGER NOT NULL,
          item_name TEXT NOT NULL,
          qty INTEGER NOT NULL,
          unit_price_piasters INTEGER NOT NULL,
          unit_cost_piasters INTEGER NOT NULL
        );
        INSERT INTO sale_items_v1 (id, sale_id, item_type, item_id, item_name, qty, unit_price_piasters, unit_cost_piasters)
        SELECT id, sale_id, item_type, item_id, item_name, qty, CAST(ROUND(unit_price * 100) AS INTEGER), CAST(ROUND(unit_cost * 100) AS INTEGER) FROM sale_items;
        DROP TABLE sale_items;
        ALTER TABLE sale_items_v1 RENAME TO sale_items;

        CREATE TABLE expenses_v1 (
          id INTEGER PRIMARY KEY,
          date TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'عام',
          title TEXT NOT NULL,
          amount_piasters INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO expenses_v1 (id, date, category, title, amount_piasters, created_at)
        SELECT id, date, category, title, CAST(ROUND(amount * 100) AS INTEGER), created_at FROM expenses;
        DROP TABLE expenses;
        ALTER TABLE expenses_v1 RENAME TO expenses;

        DELETE FROM days_off WHERE id NOT IN (
          SELECT MIN(id) FROM days_off GROUP BY date, COALESCE(barber_id, -1)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_days_off_salon ON days_off(date) WHERE barber_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_days_off_barber ON days_off(date, barber_id) WHERE barber_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(date);
        CREATE INDEX IF NOT EXISTS idx_appointments_code_phone ON appointments(code, phone);
        CREATE INDEX IF NOT EXISTS idx_appointments_phone_status ON appointments(phone, status);
        CREATE INDEX IF NOT EXISTS idx_requests_phone ON requests(phone);
        CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date);
        CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
      `);
    },
  },
  {
    version: 2,
    name: '002_accounts_and_roles',
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE users ADD COLUMN favorite_barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL;
        ALTER TABLE users ADD COLUMN pending_specialty TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN disabled_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN disabled_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
        ALTER TABLE users ADD COLUMN reviewed_at TEXT NOT NULL DEFAULT '';

        ALTER TABLE appointments ADD COLUMN customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
        ALTER TABLE requests ADD COLUMN customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

        CREATE TABLE IF NOT EXISTS customer_profiles (
          phone TEXT PRIMARY KEY,
          name TEXT NOT NULL DEFAULT '',
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          no_show_count INTEGER NOT NULL DEFAULT 0,
          late_cancel_count INTEGER NOT NULL DEFAULT 0,
          loyalty_stamps INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          actor_name TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          reason TEXT NOT NULL DEFAULT '',
          before_json TEXT NOT NULL DEFAULT '{}',
          after_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_users_role_approval ON users(role, approval_status);
        CREATE INDEX IF NOT EXISTS idx_appointments_customer_user ON appointments(customer_user_id);
        CREATE INDEX IF NOT EXISTS idx_requests_customer_user ON requests(customer_user_id);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
      `);
    },
  },
  {
    version: 3,
    name: '003_booking_queue_noshow',
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE settings ADD COLUMN cancel_cutoff_min INTEGER NOT NULL DEFAULT 60;
        ALTER TABLE settings ADD COLUMN cancellation_policy TEXT NOT NULL DEFAULT 'يمكن إلغاء أو تعديل الموعد قبل بدايته بساعة على الأقل. تكرار الغياب قد يتطلب دفع عربون للحجوزات القادمة.';
        ALTER TABLE settings ADD COLUMN no_show_deposit_threshold INTEGER NOT NULL DEFAULT 2;
        ALTER TABLE settings ADD COLUMN require_deposit_always INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE settings ADD COLUMN deposit_type TEXT NOT NULL DEFAULT 'percent' CHECK (deposit_type IN ('percent', 'fixed'));
        ALTER TABLE settings ADD COLUMN deposit_value INTEGER NOT NULL DEFAULT 50;
        ALTER TABLE settings ADD COLUMN vodafone_cash_number TEXT NOT NULL DEFAULT '';
        ALTER TABLE settings ADD COLUMN instapay_handle TEXT NOT NULL DEFAULT '';

        ALTER TABLE barbers ADD COLUMN buffer_min INTEGER;

        ALTER TABLE appointments ADD COLUMN deposit_required_piasters INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE appointments ADD COLUMN deposit_method TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN deposit_reference TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN deposit_proof_path TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN deposit_status TEXT NOT NULL DEFAULT 'none' CHECK (deposit_status IN ('none', 'pending_verification', 'verified', 'rejected'));
        ALTER TABLE appointments ADD COLUMN deposit_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
        ALTER TABLE appointments ADD COLUMN deposit_verified_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN started_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN started_at_min INTEGER;
        ALTER TABLE appointments ADD COLUMN completed_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN cancelled_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN cancel_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE appointments ADD COLUMN rescheduled_count INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE IF NOT EXISTS barber_services (
          barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
          service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
          duration_min INTEGER,
          price_piasters INTEGER,
          is_available INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY (barber_id, service_id)
        );

        CREATE TABLE IF NOT EXISTS barber_working_hours (
          barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
          weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
          is_closed INTEGER NOT NULL DEFAULT 0,
          open_min INTEGER NOT NULL,
          close_min INTEGER NOT NULL,
          PRIMARY KEY (barber_id, weekday)
        );

        CREATE TABLE IF NOT EXISTS barber_breaks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
          weekday INTEGER CHECK (weekday IS NULL OR (weekday BETWEEN 0 AND 6)),
          date TEXT,
          start_min INTEGER NOT NULL,
          end_min INTEGER NOT NULL,
          label TEXT NOT NULL DEFAULT 'راحة'
        );

        CREATE TABLE IF NOT EXISTS appointment_services (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
          service_id INTEGER NOT NULL REFERENCES services(id),
          service_name TEXT NOT NULL,
          duration_min INTEGER NOT NULL,
          price_piasters INTEGER NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );

        INSERT INTO appointment_services (appointment_id, service_id, service_name, duration_min, price_piasters, sort_order)
        SELECT a.id, a.service_id, COALESCE(s.name, 'خدمة'), a.duration_min, a.price_piasters, 0
        FROM appointments a
        LEFT JOIN services s ON s.id = a.service_id
        WHERE NOT EXISTS (SELECT 1 FROM appointment_services aps WHERE aps.appointment_id = a.id);

        CREATE TABLE IF NOT EXISTS queue_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_code TEXT NOT NULL UNIQUE,
          daily_number INTEGER NOT NULL,
          business_date TEXT NOT NULL,
          customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          customer_name TEXT NOT NULL,
          phone TEXT NOT NULL DEFAULT '',
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          requested_any INTEGER NOT NULL DEFAULT 0,
          duration_min INTEGER NOT NULL,
          price_piasters INTEGER NOT NULL,
          source TEXT NOT NULL DEFAULT 'reception' CHECK (source IN ('reception', 'qr')),
          status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'in_progress', 'done', 'cancelled', 'no_show')),
          notes TEXT NOT NULL DEFAULT '',
          joined_at_min INTEGER NOT NULL,
          called_at TEXT NOT NULL DEFAULT '',
          started_at TEXT NOT NULL DEFAULT '',
          started_at_min INTEGER,
          completed_at TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS queue_entry_services (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          queue_entry_id INTEGER NOT NULL REFERENCES queue_entries(id) ON DELETE CASCADE,
          service_id INTEGER NOT NULL REFERENCES services(id),
          service_name TEXT NOT NULL,
          duration_min INTEGER NOT NULL,
          price_piasters INTEGER NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS waitlist_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          customer_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
          date TEXT NOT NULL,
          service_ids_json TEXT NOT NULL,
          duration_min INTEGER NOT NULL,
          preferred_period TEXT NOT NULL DEFAULT 'any',
          status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'notified', 'booked', 'expired', 'cancelled')),
          notified_at TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_role TEXT NOT NULL,
          target_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          meta_json TEXT NOT NULL DEFAULT '{}',
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_queue_date_status ON queue_entries(business_date, status);
        CREATE INDEX IF NOT EXISTS idx_queue_barber_date ON queue_entries(barber_id, business_date);
        CREATE INDEX IF NOT EXISTS idx_waitlist_date_status ON waitlist_entries(date, status);
        CREATE INDEX IF NOT EXISTS idx_notifications_role ON notifications(target_role, is_read);
        CREATE INDEX IF NOT EXISTS idx_barber_breaks_barber ON barber_breaks(barber_id);
      `);
    },
  },
  {
    version: 4,
    name: '004_finance_payroll_drawers_audit',
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE barbers ADD COLUMN pay_model TEXT NOT NULL DEFAULT 'commission' CHECK (pay_model IN ('commission', 'salary', 'chair_rent'));
        ALTER TABLE barbers ADD COLUMN commission_pct INTEGER NOT NULL DEFAULT 50;
        ALTER TABLE barbers ADD COLUMN product_commission_pct INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE barbers ADD COLUMN fixed_salary_piasters INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE barbers ADD COLUMN chair_rent_piasters INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE barbers ADD COLUMN chair_rent_period TEXT NOT NULL DEFAULT 'daily' CHECK (chair_rent_period IN ('daily', 'weekly', 'monthly'));

        CREATE TABLE IF NOT EXISTS sales_v4 (
          id INTEGER PRIMARY KEY,
          date TEXT NOT NULL,
          appointment_id INTEGER REFERENCES appointments(id),
          queue_entry_id INTEGER REFERENCES queue_entries(id),
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          customer_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          subtotal_piasters INTEGER NOT NULL DEFAULT 0,
          discount_piasters INTEGER NOT NULL DEFAULT 0,
          loyalty_discount_piasters INTEGER NOT NULL DEFAULT 0,
          deposit_applied_piasters INTEGER NOT NULL DEFAULT 0,
          total_piasters INTEGER NOT NULL,
          tip_piasters INTEGER NOT NULL DEFAULT 0,
          payment TEXT NOT NULL CHECK (payment IN ('cash', 'card', 'wallet', 'split')),
          idempotency_key TEXT UNIQUE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          is_voided INTEGER NOT NULL DEFAULT 0,
          void_reason TEXT NOT NULL DEFAULT '',
          voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          voided_at TEXT NOT NULL DEFAULT ''
        );

        INSERT INTO sales_v4 (
          id, date, appointment_id, queue_entry_id, barber_id, customer_user_id, customer_name, phone,
          subtotal_piasters, discount_piasters, loyalty_discount_piasters, deposit_applied_piasters,
          total_piasters, tip_piasters, payment, created_by, created_at, is_voided
        )
        SELECT
          id, date, appointment_id, NULL, barber_id, NULL, customer_name, phone,
          total_piasters + discount_piasters, discount_piasters, 0, 0,
          total_piasters, 0, payment, NULL, created_at, 0
        FROM sales;

        CREATE TABLE sale_items_v4 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sale_id INTEGER NOT NULL REFERENCES sales_v4(id) ON DELETE CASCADE,
          item_type TEXT NOT NULL CHECK (item_type IN ('service', 'product')),
          item_id INTEGER NOT NULL,
          item_name TEXT NOT NULL,
          qty INTEGER NOT NULL,
          unit_price_piasters INTEGER NOT NULL,
          unit_cost_piasters INTEGER NOT NULL
        );
        INSERT INTO sale_items_v4 SELECT * FROM sale_items;

        DROP TABLE sale_items;
        DROP TABLE sales;
        ALTER TABLE sales_v4 RENAME TO sales;
        ALTER TABLE sale_items_v4 RENAME TO sale_items;

        CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_active_appt ON sales(appointment_id) WHERE appointment_id IS NOT NULL AND is_voided = 0;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_active_queue ON sales(queue_entry_id) WHERE queue_entry_id IS NOT NULL AND is_voided = 0;
        CREATE INDEX IF NOT EXISTS idx_sales_date_void ON sales(date, is_voided);

        CREATE TABLE IF NOT EXISTS sale_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
          method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'wallet')),
          amount_piasters INTEGER NOT NULL,
          reference TEXT NOT NULL DEFAULT ''
        );

        INSERT INTO sale_payments (sale_id, method, amount_piasters, reference)
        SELECT id, payment, total_piasters, '' FROM sales WHERE total_piasters > 0 AND payment IN ('cash', 'card', 'wallet');

        ALTER TABLE expenses ADD COLUMN paid_from_drawer INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE expenses ADD COLUMN idempotency_key TEXT;
        ALTER TABLE expenses ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
        ALTER TABLE expenses ADD COLUMN is_voided INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE expenses ADD COLUMN void_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE expenses ADD COLUMN voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
        ALTER TABLE expenses ADD COLUMN voided_at TEXT NOT NULL DEFAULT '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_idemp ON expenses(idempotency_key) WHERE idempotency_key IS NOT NULL;

        CREATE TABLE IF NOT EXISTS stock_movements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL REFERENCES products(id),
          movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'sale_void', 'adjustment', 'damage')),
          qty_delta INTEGER NOT NULL,
          unit_cost_piasters INTEGER NOT NULL DEFAULT 0,
          total_cost_piasters INTEGER NOT NULL DEFAULT 0,
          supplier TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          ref_type TEXT NOT NULL DEFAULT '',
          ref_id INTEGER,
          idempotency_key TEXT UNIQUE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS barber_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          barber_id INTEGER NOT NULL REFERENCES barbers(id),
          date TEXT NOT NULL,
          entry_type TEXT NOT NULL CHECK (entry_type IN ('advance', 'deduction', 'bonus', 'payout', 'chair_rent')),
          amount_piasters INTEGER NOT NULL,
          paid_from_drawer INTEGER NOT NULL DEFAULT 1,
          note TEXT NOT NULL DEFAULT '',
          idempotency_key TEXT UNIQUE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          is_voided INTEGER NOT NULL DEFAULT 0,
          void_reason TEXT NOT NULL DEFAULT '',
          voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          voided_at TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS cash_drawers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          business_date TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
          opening_balance_piasters INTEGER NOT NULL DEFAULT 0,
          expected_cash_piasters INTEGER NOT NULL DEFAULT 0,
          actual_cash_piasters INTEGER,
          variance_piasters INTEGER NOT NULL DEFAULT 0,
          cash_sales_piasters INTEGER NOT NULL DEFAULT 0,
          card_sales_piasters INTEGER NOT NULL DEFAULT 0,
          wallet_sales_piasters INTEGER NOT NULL DEFAULT 0,
          cash_expenses_piasters INTEGER NOT NULL DEFAULT 0,
          cash_ledger_out_piasters INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          opened_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          opened_by_name TEXT NOT NULL DEFAULT '',
          opened_at TEXT NOT NULL DEFAULT '',
          closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          closed_by_name TEXT NOT NULL DEFAULT '',
          closed_at TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_stock_movements_prod ON stock_movements(product_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_barber_ledger_barber_date ON barber_ledger(barber_id, date, is_voided);
      `);
    },
  },
  {
    version: 5,
    name: '005_retention_reviews_gallery_loyalty',
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE settings ADD COLUMN loyalty_enabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE settings ADD COLUMN loyalty_target_visits INTEGER NOT NULL DEFAULT 10;
        ALTER TABLE settings ADD COLUMN loyalty_reward_type TEXT NOT NULL DEFAULT 'free_cheapest_service' CHECK (loyalty_reward_type IN ('free_cheapest_service', 'percent_off', 'fixed_off'));
        ALTER TABLE settings ADD COLUMN loyalty_reward_value INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE IF NOT EXISTS reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          appointment_id INTEGER UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
          queue_entry_id INTEGER UNIQUE REFERENCES queue_entries(id) ON DELETE CASCADE,
          barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
          customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          customer_phone TEXT NOT NULL DEFAULT '',
          customer_name TEXT NOT NULL DEFAULT '',
          rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
          comment TEXT NOT NULL DEFAULT '',
          is_visible INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS barber_photos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
          photo_path TEXT NOT NULL,
          caption TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
          uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          review_note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          reviewed_at TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_reviews_barber_vis ON reviews(barber_id, is_visible);
        CREATE INDEX IF NOT EXISTS idx_barber_photos_barber_status ON barber_photos(barber_id, status);
      `);
    },
  },
  {
    version: 6,
    name: '006_request_payments',
    up(sqlite) {
      sqlite.exec(`
        ALTER TABLE requests ADD COLUMN pay_method TEXT NOT NULL DEFAULT '';
        ALTER TABLE requests ADD COLUMN pay_reference TEXT NOT NULL DEFAULT '';
      `);
    },
  },
];

function runMigrations(sqlite) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    sqlite.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec('BEGIN IMMEDIATE;');
    try {
      migration.up(sqlite);
      const fkIssues = sqlite.prepare('PRAGMA foreign_key_check').all();
      if (fkIssues.length > 0) {
        throw new Error(`Foreign key check failed in migration ${migration.version}: ${JSON.stringify(fkIssues)}`);
      }
      sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      sqlite.exec('COMMIT;');
    } catch (err) {
      try { sqlite.exec('ROLLBACK;'); } catch {}
      sqlite.exec('PRAGMA foreign_keys = ON;');
      throw err;
    }
    sqlite.exec('PRAGMA foreign_keys = ON;');
  }
}

module.exports = { MIGRATIONS, runMigrations };
