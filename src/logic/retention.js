(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  if (typeof require !== 'undefined') {
    if (!Salon.time) require('./time.js');
    if (!Salon.validation) require('./validation.js');
  }

  const { time, validation } = Salon;

  /**
   * Convert Egyptian mobile (01xxxxxxxxx) to international E.164 digits without '+'.
   */
  function toWhatsAppPhone(phone) {
    const clean = validation.normalizePhone(phone);
    if (!validation.isValidPhone(clean)) return '';
    return `2${clean}`; // 01xxxxxxxxx -> 201xxxxxxxxx
  }

  function buildWhatsAppUrl(phone, text) {
    const waPhone = toWhatsAppPhone(phone);
    if (!waPhone) return '';
    return `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
  }

  function messageText(template, data = {}) {
    const salonName = data.salonName || 'الصالون';
    const customerName = data.customerName || 'يا فندم';
    const barberName = data.barberName || '';
    const dateText = data.date ? time.longDate(data.date) : '';
    const timeText = Number.isInteger(data.start) ? time.format12(data.start, { markOvernight: true }) : '';

    if (template === 'confirm') {
      return `أهلاً ${customerName} 👋\nتم تأكيد حجزك في ${salonName}${barberName ? ` مع ${barberName}` : ''}.\n📅 ${dateText} — ⏰ ${timeText}${data.code ? `\nرقم الحجز: ${data.code}` : ''}\nنورتنا!`;
    }
    if (template === 'remind') {
      return `أهلاً ${customerName} 👋\nبنفكرك بميعادك في ${salonName}${barberName ? ` مع ${barberName}` : ''} يوم ${dateText} الساعة ${timeText}.\nفي انتظارك!`;
    }
    if (template === 'queue_soon') {
      return `أهلاً ${customerName} 👋\nدورك قرب في ${salonName}${barberName ? ` مع ${barberName}` : ''}${data.ticketCode ? ` (تذكرة ${data.ticketCode})` : ''}.\nتقدر تتجهز علشان كرسيك هيفضى قريب!`;
    }
    if (template === 'miss_you') {
      return `أهلاً ${customerName} 👋\nوحشتنا في ${salonName}! بقالك فترة مشرفناش، مستنيينك في أي وقت لحلاقة جديدة.`;
    }
    return '';
  }

  function whatsAppLink(template, data = {}) {
    const text = messageText(template, data);
    return buildWhatsAppUrl(data.phone, text);
  }

  function barberRatingsSummary(reviews) {
    const map = new Map();
    for (const r of (reviews || [])) {
      if (r.isVisible === false) continue;
      const cur = map.get(r.barberId) || { sum: 0, count: 0 };
      cur.sum += r.rating;
      cur.count += 1;
      map.set(r.barberId, cur);
    }
    const out = {};
    for (const [bId, v] of map.entries()) {
      out[bId] = {
        count: v.count,
        average: Number((v.sum / v.count).toFixed(1)),
      };
    }
    return out;
  }

  Salon.retention = {
    toWhatsAppPhone,
    buildWhatsAppUrl,
    messageText,
    whatsAppLink,
    barberRatingsSummary,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.retention;
  }
})(globalThis);
