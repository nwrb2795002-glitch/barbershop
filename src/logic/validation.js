(function (root) {
  const Salon = root.Salon || (root.Salon = {});

  const MESSAGES = {
    NAME: 'اكتب اسمك (من حرفين لـ 60 حرف).',
    PHONE: 'رقم الموبايل لازم يكون 11 رقم ويبدأ بـ 01.',
    SERVICE: 'الخدمة دي مش متاحة، اختار خدمة تانية.',
    BARBER: 'الحلاق ده مش متاح، اختار حلاق تاني.',
    DATE: 'اختار يوم صحيح.',
    PAST: 'الميعاد ده فات، اختار ميعاد بعده.',
    TOO_FAR: 'الحجز متاح في الأيام المحددة بس.',
    DAY_OFF: 'اليوم ده إجازة، اختار يوم تاني.',
    OUT_OF_HOURS: 'الميعاد ده برا مواعيد العمل.',
    TAKEN: 'الميعاد ده اتحجز، اختار ميعاد تاني.',
    NOT_FOUND: 'مفيش سجل بالبيانات دي.',
    CANNOT_CANCEL: 'الحجز ده ماينفعش يتلغي (اتلغى قبل كده أو ميعاده فات).',
    STATUS: 'حالة الحجز غير معروفة.',
    STORAGE: 'حصل مشكلة في الاتصال بالسيرفر، جرب تاني.',
    ITEM_NAME: 'اكتب اسم من حرفين لـ 40 حرف.',
    DUPLICATE: 'الاسم ده موجود قبل كده.',
    DURATION: 'المدة لازم تكون من 5 لـ 240 دقيقة، ومن مضاعفات 5.',
    PRICE: 'اكتب سعر من 0 لـ 100000 جنيه.',
    OFF_PAST: 'اختار يوم من النهارده أو بعده.',
    OFF_EXISTS: 'الإجازة دي متسجلة قبل كده.',
    HOURS: 'وقت القفل لازم يكون بعد وقت الفتح، وميتعداش 6 صباح اليوم التالي.',
    HOURS_OVERLAP: 'ساعات السهر بعد منتصف الليل متداخلة مع وقت فتح اليوم اللي بعده.',
    EMPTY_SALE: 'ضيف خدمة أو منتج للفاتورة.',
    STOCK: 'الكمية المطلوبة مش موجودة في المخزن.',
    DISCOUNT: 'الخصم لازم يكون من صفر لحد إجمالي الفاتورة.',
    NUMBER: 'اكتب أرقام صحيحة من صفر أو أكتر.',
    EXPENSE: 'اكتب بند المصروف ومبلغ أكبر من صفر.',
    SOLD: 'الحجز ده ليه فاتورة. الغي الفاتورة من الكاشير الأول.',
    ALREADY_BILLED: 'الحجز ده اتحاسب قبل كده.',
    CANNOT_BILL: 'الحجز ده مش في حالة تسمح بتحصيله.',
    PAYMENT: 'اختار طريقة دفع صحيحة.',
    DETAILS: 'اكتب تفاصيل الحلقة (من 5 لـ 500 حرف).',
    OFFER: 'اكتب السعر اللي هتدفعه، من 1 لـ 100000 جنيه.',
    ANSWERED: 'الطلب ده اترد عليه قبل كده.',
    AUTH_REQUIRED: 'لازم تسجل دخول الأول.',
    FORBIDDEN: 'معندكش صلاحية للخطوة دي.',
    BAD_CREDENTIALS: 'بيانات الدخول غلط.',
    ACCOUNT_DISABLED: 'الحساب ده موقوف حالياً.',
    ACCOUNT_PENDING: 'حسابك مستني موافقة المدير.',
    ACCOUNT_REJECTED: 'طلب تسجيل الحساب اترفض.',
    USERNAME: 'اسم المستخدم لازم يكون 3 حروف أو أرقام على الأقل بالإنجليزي.',
    PASSWORD: 'كلمة المرور لازم تكون 6 حروف أو أرقام على الأقل.',
    WRONG_PASSWORD: 'كلمة المرور الحالية غلط.',
    LAST_ADMIN: 'ماينفعش توقف آخر حساب مدير نشط في النظام.',
    SALON_INFO: 'اكتب اسم الصالون والعنوان بشكل صحيح.',
    BAD_IMAGE: 'الصورة لازم تكون JPG أو PNG أو WebP وبحجم أقل من 2 ميجا.',
    RATE_LIMITED: 'محاولات كتير في وقت قصير. استنى شوية وجرب تاني.',
    TOO_MANY_BOOKINGS: 'وصلت للحد الأقصى للحجوزات المفتوحة حالياً لنفس الرقم.',
    SETUP_REQUIRED: 'لازم تكمل إعداد الصالون لأول مرة الأول.',
    SETUP_ALREADY_DONE: 'معالج الإعداد خلص قبل كده.',
    SETUP_SERVICES: 'ضيف خدمة واحدة صالحة على الأقل.',
    SETUP_BARBERS: 'ضيف حلاق واحد على الأقل أو فعّل أن المدير يشتغل حلاق.',
    PHONE_EXISTS: 'رقم الموبايل ده مسجل بحساب تاني قبل كده.',
    USERNAME_EXISTS: 'اسم المستخدم ده مستخدم قبل كده، اختار اسم تاني.',
    ALREADY_CLAIMED: 'الحجز ده مربوط بحساب تاني بالفعل.',
    CLAIM_MISMATCH: 'مفيش حجز مطابق لرقم الحجز والموبايل ده.',
    APPROVAL_DONE: 'طلب الحساب ده اترد عليه قبل كده.',
    CANNOT_DISABLE_SELF: 'ماينفعش توقف حسابك الحالي.',
    MUST_CHANGE_PASSWORD: 'لازم تغير كلمة المرور المؤقتة الأول.',
    CANNOT_RESCHEDULE: 'الحجز ده ماينفعش يتعدل ميعاده حالياً.',
    CANCEL_CUTOFF: 'عدى الوقت المسموح للإلغاء أو التعديل قبل الموعد. تواصل مع الصالون.',
    BREAK_INVALID: 'وقت البريك غير صحيح.',
    QUEUE_CLOSED: 'الصالون أو الحلاق قافل أو الوقت المتبقي غير كافي للطابور.',
    QUEUE_NOT_FOUND: 'مفيش تذكرة طابور بالرقم ده.',
    DEPOSIT_REQUIRED: 'النظام يطلب تأكيد عربون لهذا الحجز.',
    DEPOSIT_INVALID: 'بيانات العربون غير صالحة.',
    WAITLIST_EXISTS: 'أنت مسجل بالفعل في قائمة الانتظار لليوم ده.',
    VOID_REASON: 'لازم تكتب سبب الإلغاء (حرفين على الأقل).',
    ALREADY_VOIDED: 'السجل ده ملغي بالفعل.',
    SPLIT_MISMATCH: 'مجموع الدفع المقسّم لازم يساوي المبلغ المطلوب بالظبط.',
    TIP_INVALID: 'قيمة الإكرامية غير صالحة.',
    DRAWER_ALREADY_OPEN: 'اليومية مفتوحة بالفعل للتاريخ ده.',
    DRAWER_NOT_OPEN: 'لازم تفتح اليومية برصيد البداية الأول.',
    DRAWER_CLOSED: 'اليومية دي مقفولة بالفعل.',
    LEDGER_INVALID: 'بيانات القيد المالي غير صحيحة.',
    STOCK_MOVEMENT_INVALID: 'حركة المخزن غير صالحة أو الكمية لا تكفي.',
    PAY_MODEL_INVALID: 'نظام حساب الحلاق غير صحيح.',
    REVIEW_NOT_ALLOWED: 'التقييم متاح بس بعد ما الزيارة تخلص.',
    REVIEW_ALREADY_EXISTS: 'الزيارة دي اتقيّمت قبل كده.',
    REVIEW_RATING: 'التقييم لازم يكون من 1 لـ 5 نجوم.',
    PHOTO_REQUIRED: 'اختار صورة الأول.',
    BACKUP_INVALID: 'ملف النسخة الاحتياطية غير صالح أو تالف.',
    BACKUP_DISABLED: 'النسخ والاسترجاع غير متاح لقاعدة البيانات المؤقتة.',
  };

  const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

  function toLatinDigits(text) {
    return String(text ?? '').replace(ARABIC_DIGITS, (digit) => {
      const code = digit.charCodeAt(0);
      return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
    });
  }

  const normalizePhone = (text) => toLatinDigits(text).replace(/[\s-]/g, '');
  const isValidPhone = (text) => /^01\d{9}$/.test(normalizePhone(text));
  const cleanName = (text) => String(text ?? '').trim().replace(/\s+/g, ' ');

  function isValidName(text) {
    const name = cleanName(text);
    return name.length >= 2 && name.length <= 60 && /\p{L}/u.test(name);
  }

  function parseNumber(value) {
    const cleaned = toLatinDigits(value).trim();
    return cleaned === '' ? NaN : Number(cleaned);
  }

  /**
   * Convert an EGP amount (number or string) to integer piasters.
   * Rejects inputs with finer precision than 1 piaster (2 decimals).
   */
  function egpToPiasters(value) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return NaN;
      const scaled = value * 100;
      const rounded = Math.round(scaled);
      if (Math.abs(scaled - rounded) > 1e-6) return NaN;
      return rounded;
    }
    const cleaned = toLatinDigits(value).trim();
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return NaN;
    const neg = cleaned.startsWith('-');
    const unsigned = neg ? cleaned.slice(1) : cleaned;
    const [whole, frac = ''] = unsigned.split('.');
    const piasters = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    return neg ? -piasters : piasters;
  }

  /**
   * Convert integer piasters to EGP numeric value.
   */
  function piastersToEgp(piasters) {
    return Number(piasters || 0) / 100;
  }

  /**
   * Format integer piasters as Arabic EGP string (e.g., 10000 -> "100 ج.م", 10050 -> "100.5 ج.م").
   */
  function formatMoney(piasters) {
    const val = Number(piasters || 0) / 100;
    const formatted = Number.isInteger(val)
      ? val.toLocaleString('en-US')
      : val.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    return `${formatted} ج.م`;
  }

  /**
   * Validate an explicit integer piasters value within [min, max].
   */
  function isValidPiasters(value, min = 0, max = 10000000) {
    return Number.isInteger(value) && value >= min && value <= max;
  }

  /**
   * Parse an integer piasters input strictly (rejects null, empty strings, floats, booleans).
   */
  function parsePiasters(value) {
    if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
    if (typeof value === 'string') {
      const cleaned = toLatinDigits(value).trim();
      return /^-?\d+$/.test(cleaned) ? Number(cleaned) : NaN;
    }
    return NaN;
  }

  const fail = (error, extra = {}) => ({ ok: false, error, message: MESSAGES[error] || error, ...extra });

  Salon.validation = {
    MESSAGES,
    toLatinDigits,
    normalizePhone,
    isValidPhone,
    cleanName,
    isValidName,
    parseNumber,
    egpToPiasters,
    piastersToEgp,
    formatMoney,
    isValidPiasters,
    parsePiasters,
    fail,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.validation;
  }
})(globalThis);
