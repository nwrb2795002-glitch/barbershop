-- Reference schema (v5 — latest version managed by src/migrations.js)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  setup_completed INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  slot_step INTEGER NOT NULL DEFAULT 15,
  max_days_ahead INTEGER NOT NULL DEFAULT 14,
  buffer_min INTEGER NOT NULL DEFAULT 0,
  max_open_bookings_per_phone INTEGER NOT NULL DEFAULT 2,
  cancel_cutoff_min INTEGER NOT NULL DEFAULT 60,
  cancellation_policy TEXT NOT NULL DEFAULT '',
  no_show_deposit_threshold INTEGER NOT NULL DEFAULT 2,
  require_deposit_always INTEGER NOT NULL DEFAULT 0,
  deposit_type TEXT NOT NULL DEFAULT 'percent' CHECK (deposit_type IN ('percent', 'fixed')),
  deposit_value INTEGER NOT NULL DEFAULT 50,
  vodafone_cash_number TEXT NOT NULL DEFAULT '',
  instapay_handle TEXT NOT NULL DEFAULT '',
  loyalty_enabled INTEGER NOT NULL DEFAULT 0,
  loyalty_target_visits INTEGER NOT NULL DEFAULT 10,
  loyalty_reward_type TEXT NOT NULL DEFAULT 'free_cheapest_service' CHECK (loyalty_reward_type IN ('free_cheapest_service', 'percent_off', 'fixed_off')),
  loyalty_reward_value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS barbers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  specialty TEXT NOT NULL DEFAULT '',
  buffer_min INTEGER,
  pay_model TEXT NOT NULL DEFAULT 'commission' CHECK (pay_model IN ('commission', 'salary', 'chair_rent')),
  commission_pct INTEGER NOT NULL DEFAULT 50,
  product_commission_pct INTEGER NOT NULL DEFAULT 0,
  fixed_salary_piasters INTEGER NOT NULL DEFAULT 0,
  chair_rent_piasters INTEGER NOT NULL DEFAULT 0,
  chair_rent_period TEXT NOT NULL DEFAULT 'daily' CHECK (chair_rent_period IN ('daily', 'weekly', 'monthly')),
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  phone TEXT UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'barber', 'customer')),
  barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
  favorite_barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
  pending_specialty TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  password_hash TEXT NOT NULL,
  is_default_password INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  disabled_reason TEXT NOT NULL DEFAULT '',
  disabled_at TEXT NOT NULL DEFAULT '',
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  scope_key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 0,
  window_start_ms INTEGER NOT NULL,
  blocked_until_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  duration_min INTEGER NOT NULL,
  price_piasters INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS barber_services (
  barber_id INTEGER NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  duration_min INTEGER,
  price_piasters INTEGER,
  is_available INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (barber_id, service_id)
);

CREATE TABLE IF NOT EXISTS working_hours (
  weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  is_closed INTEGER NOT NULL DEFAULT 0,
  open_min INTEGER NOT NULL,
  close_min INTEGER NOT NULL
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

CREATE TABLE IF NOT EXISTS days_off (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  barber_id INTEGER REFERENCES barbers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT ''
);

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

CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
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
  deposit_required_piasters INTEGER NOT NULL DEFAULT 0,
  deposit_method TEXT NOT NULL DEFAULT '',
  deposit_reference TEXT NOT NULL DEFAULT '',
  deposit_proof_path TEXT NOT NULL DEFAULT '',
  deposit_status TEXT NOT NULL DEFAULT 'none' CHECK (deposit_status IN ('none', 'pending_verification', 'verified', 'rejected')),
  deposit_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deposit_verified_at TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT '',
  started_at_min INTEGER,
  completed_at TEXT NOT NULL DEFAULT '',
  cancelled_at TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT NOT NULL DEFAULT '',
  rescheduled_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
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

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  customer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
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
  created_at TEXT NOT NULL,
  pay_method TEXT NOT NULL DEFAULT '',
  pay_reference TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  price_piasters INTEGER NOT NULL,
  cost_piasters INTEGER NOT NULL,
  stock INTEGER NOT NULL,
  min_stock INTEGER NOT NULL DEFAULT 3,
  is_active INTEGER NOT NULL DEFAULT 1
);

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

CREATE TABLE IF NOT EXISTS sales (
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

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL CHECK (item_type IN ('service', 'product')),
  item_id INTEGER NOT NULL,
  item_name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price_piasters INTEGER NOT NULL,
  unit_cost_piasters INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sale_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'wallet')),
  amount_piasters INTEGER NOT NULL,
  reference TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'عام',
  title TEXT NOT NULL,
  amount_piasters INTEGER NOT NULL,
  paid_from_drawer INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  is_voided INTEGER NOT NULL DEFAULT 0,
  void_reason TEXT NOT NULL DEFAULT '',
  voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  voided_at TEXT NOT NULL DEFAULT ''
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
