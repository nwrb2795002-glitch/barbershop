(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  const TIMEZONE = 'Africa/Cairo';
  const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const pad = (n) => String(n).padStart(2, '0');

  const CAIRO_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const MONTH_FMT = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'UTC',
    month: 'long',
  });

  /**
   * Extract Cairo wall-clock calendar and clock components for a Date instant.
   */
  function cairoParts(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const parts = {};
    for (const p of CAIRO_PARTS_FMT.formatToParts(d)) {
      if (p.type !== 'literal') parts[p.type] = Number(p.value);
    }
    return {
      year: parts.year,
      month: parts.month,
      day: parts.day,
      hour: parts.hour % 24,
      minute: parts.minute,
    };
  }

  /**
   * Return the Africa/Cairo calendar key (YYYY-MM-DD) for a Date instant.
   */
  function toDateKey(date = new Date()) {
    const p = cairoParts(date);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  }

  /**
   * Return a UTC-noon Date representing the given YYYY-MM-DD calendar date.
   * Using UTC noon ensures round-trip formatting in Africa/Cairo never drifts by a day.
   */
  function fromDateKey(key) {
    const [year, month, day] = String(key).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  }

  /**
   * Validate a strict YYYY-MM-DD calendar date string.
   */
  function isValidDateKey(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return false;
    const [y, m, d] = String(key).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  /**
   * Day number since Unix epoch for pure calendar arithmetic.
   */
  function dayNumber(key) {
    const [y, m, d] = String(key).split('-').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
  }

  function addDays(key, count) {
    const [y, m, d] = String(key).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + count, 12, 0, 0));
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  const weekday = (key) => {
    const [y, m, d] = String(key).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  };

  const dayName = (key) => DAY_NAMES[weekday(key)];

  /**
   * Minutes elapsed since midnight in Africa/Cairo wall-clock time.
   */
  function minutesOfDay(date = new Date()) {
    const p = cairoParts(date);
    return p.hour * 60 + p.minute;
  }

  /**
   * Absolute Cairo epoch minutes for comparing slots across midnight shifts.
   */
  const slotEpochMin = (dateKey, minutes) => dayNumber(dateKey) * 1440 + minutes;
  const nowEpochMin = (date = new Date()) => slotEpochMin(toDateKey(date), minutesOfDay(date));

  /**
   * Construct an exact Date corresponding to an Africa/Cairo local date and clock time.
   */
  function fromCairo(dateKey, hour, minute = 0) {
    const [y, m, d] = String(dateKey).split('-').map(Number);
    let guess = Date.UTC(y, m - 1, d, hour, minute, 0) - 2 * 3600000;
    for (let i = 0; i < 3; i += 1) {
      const p = cairoParts(new Date(guess));
      const actualMin = dayNumber(`${p.year}-${pad(p.month)}-${pad(p.day)}`) * 1440 + p.hour * 60 + p.minute;
      const targetMin = dayNumber(dateKey) * 1440 + hour * 60 + minute;
      const diff = targetMin - actualMin;
      if (diff === 0) break;
      guess += diff * 60000;
    }
    return new Date(guess);
  }

  function format12(minutes, { markOvernight = false } = {}) {
    const hour24 = Math.floor(minutes / 60) % 24;
    const period = hour24 < 12 ? 'ص' : 'م';
    const text = `${hour24 % 12 || 12}:${pad(minutes % 60)} ${period}`;
    return markOvernight && minutes >= 1440 ? `${text} (بعد نص الليل)` : text;
  }

  function longDate(key) {
    const [y, m, d] = String(key).split('-').map(Number);
    const utcDate = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const month = MONTH_FMT.format(utcDate);
    return `${dayName(key)} ${d} ${month}`;
  }

  Salon.time = {
    TIMEZONE,
    DAY_NAMES,
    cairoParts,
    toDateKey,
    fromDateKey,
    isValidDateKey,
    dayNumber,
    addDays,
    weekday,
    dayName,
    minutesOfDay,
    slotEpochMin,
    nowEpochMin,
    fromCairo,
    format12,
    longDate,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.time;
  }
})(globalThis);
