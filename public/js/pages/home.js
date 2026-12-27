(function (Salon) {
  Salon.pages.home = async () => {
    const { $, el, money, longDate, applySalonBranding, renderErrorState } = Salon.ui;
    const { time, booking, api } = Salon;

    async function render() {
      const res = await api.get('/api/public');
      if (!res.ok) {
        renderErrorState(res.message);
        return;
      }
      if (!res.setupCompleted || !res.data) {
        location.replace('/?page=setup');
        return;
      }

      const db = res.data;
      const now = new Date();
      const today = time.toDateKey(now);
      const activeDate = booking.currentBusinessDate(db, now);

      applySalonBranding(db.salon);
      $('#salon-name').textContent = db.salon.name;
      $('#about').textContent = db.salon.about;
      $('#address').textContent = db.salon.address;

      const phoneEl = $('#salon-phone');
      if (db.salon.phone) {
        phoneEl.replaceChildren('موبايل الصالون: ', el('a', { href: `tel:${db.salon.phone}`, dir: 'ltr' }, db.salon.phone));
      } else {
        phoneEl.textContent = '';
      }

      $('#services').replaceChildren(
        ...db.services
          .filter((s) => s.isActive)
          .map((s) =>
            el('li', {},
              el('a', { href: `/?page=booking&service=${s.id}` },
                el('span', { class: 'price-name' }, s.name, el('small', {}, `${s.durationMin} دقيقة`)),
                el('span', { class: 'price' }, money(s.pricePiasters)),
              ),
            ),
          ),
      );

      const range = ({ open, close }) => `من ${time.format12(open)} لـ ${time.format12(close, { markOvernight: true })}`;
      const activeWeekday = time.weekday(activeDate);
      $('#hours').replaceChildren(
        ...[6, 0, 1, 2, 3, 4, 5].map((day) => {
          const hours = db.workingHours[day];
          return el('tr', { class: day === activeWeekday ? 'today' : '' },
            el('th', { scope: 'row' }, time.DAY_NAMES[day]),
            el('td', { class: hours.isClosed ? 'closed' : '' }, hours.isClosed ? 'إجازة' : range(hours)),
          );
        }),
      );

      const limit = time.addDays(today, booking.maxDaysOf(db));
      const offs = db.daysOff
        .filter((off) => off.barberId === null && off.date >= activeDate && off.date <= limit)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (offs.length) {
        $('#upcoming-off').replaceChildren(
          el('p', { class: 'notice notice-warn' }, `إجازة استثنائية: ${offs.map((o) => longDate(o.date)).join('، ')}`),
        );
      } else {
        $('#upcoming-off').replaceChildren();
      }

      const activeHours = booking.isDayOff(db, activeDate) ? null : booking.hoursFor(db, activeDate);
      const minutes = activeDate === today ? time.minutesOfDay(now) : time.minutesOfDay(now) + 1440;
      const isOpen = Boolean(activeHours) && minutes >= activeHours.open && minutes < activeHours.close;
      let statusText = 'قافلين النهارده';
      if (isOpen) statusText = `فاتحين دلوقتي لحد ${time.format12(activeHours.close, { markOvernight: true })}`;
      else if (activeHours && minutes < activeHours.open) statusText = `هنفتح النهارده ${time.format12(activeHours.open)}`;
      else if (activeHours) statusText = 'قفلنا النهارده';
      $('#open-now').textContent = statusText;
      $('#live').classList.toggle('is-open', isOpen);

      const service = db.services.find((s) => s.isActive);
      const maxDays = booking.maxDaysOf(db);
      let foundNext = false;
      for (let i = 0; service && i <= maxDays + 1; i += 1) {
        const date = time.addDays(activeDate, i);
        const [start] = booking.availableSlots(db, { barberId: booking.ANY_BARBER, serviceId: service.id, date }, now);
        if (start === undefined) continue;
        const [clock, period] = time.format12(start).split(' ');
        const dayText = date === activeDate
          ? (activeDate === today ? 'النهارده' : 'سهرة الليلة')
          : (date === today ? 'النهارده' : longDate(date));
        $('#next-time').replaceChildren(clock, el('small', {}, period));
        $('#next-note').replaceChildren(
          `أقرب ميعاد ${service.name}: `,
          el('b', {}, dayText),
        );
        $('#book').href = `/?page=booking&service=${service.id}`;
        foundNext = true;
        break;
      }
      if (!foundNext) {
        $('#next-time').replaceChildren();
        $('#next-note').textContent = 'مفيش مواعيد فاضية في الأيام الجاية.';
      }

      const hero = $('.hero');
      let extraActions = $('#home-extra-actions');
      if (!extraActions) {
        extraActions = el('div', { id: 'home-extra-actions', class: 'actions', style: 'margin-top: var(--space-2)' },
          el('a', { class: 'btn btn-outline', href: '/?page=queue' }, 'الطابور المباشر (بدون حجز)'),
          el('a', { class: 'btn btn-outline', href: '/?page=request' }, 'طلب خاص'));
        hero.append(extraActions);
      }

      const loyaltyBox = $('#home-loyalty');
      if (db.salon.loyaltyEnabled) {
        let rewardText = 'أرخص خدمة مجاناً';
        if (db.salon.loyaltyRewardType === 'percent_off') rewardText = `خصم ${db.salon.loyaltyRewardValue}% على الخدمات`;
        else if (db.salon.loyaltyRewardType === 'fixed_off') rewardText = `خصم ${money(db.salon.loyaltyRewardValue)}`;
        loyaltyBox.replaceChildren(
          el('div', { class: 'loyalty-banner' },
            el('strong', {}, `برنامج الولاء: `),
            `كل ${db.salon.loyaltyTargetVisits} زيارات مدفوعة تاخد ${rewardText} — `,
            el('a', { href: '/?page=account' }, 'تابع نقاطك من حسابك')),
        );
      } else {
        loyaltyBox.replaceChildren();
      }

      const barbersShowcase = $('#barbers-showcase');
      const activeBarbers = db.barbers.filter((b) => b.isActive);
      const approvedPhotos = db.barberPhotos || [];
      const ratings = db.barberRatings || {};
      if (activeBarbers.length) {
        barbersShowcase.hidden = false;
        const cards = activeBarbers.map((b) => {
          const r = ratings[b.id];
          const ratingLabel = r ? `★ ${r.average} (${r.count} تقييم)` : 'جديد';
          const photos = approvedPhotos.filter((p) => p.barberId === b.id).slice(0, 4);
          return el('div', { style: 'margin-bottom: var(--space-4)' },
            el('div', { style: 'display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap' },
              el('p', { style: 'margin:0' }, el('strong', {}, b.name), b.specialty ? ` — ${b.specialty}` : '', ' ', el('span', { class: 'status status-confirmed' }, ratingLabel)),
              el('a', { class: 'btn btn-outline btn-small', href: `/?page=booking&barber=${b.id}` }, `احجز مع ${b.name}`)),
            photos.length > 0 && el('div', { class: 'gallery-grid' },
              photos.map((p) =>
                el('div', { class: 'gallery-card' },
                  el('img', { src: p.photoPath, alt: p.caption || `شغل ${b.name}`, loading: 'lazy' }),
                  p.caption && el('div', { class: 'gallery-meta' }, p.caption)))));
        });
        barbersShowcase.replaceChildren(el('h2', {}, 'فريق الحلاقين ومعرض الشغل'), ...cards);
      } else {
        barbersShowcase.hidden = true;
      }

      const reviewsShowcase = $('#reviews-showcase');
      const recentReviews = (db.reviews || []).slice(0, 6);
      if (recentReviews.length) {
        const barberMap = new Map(db.barbers.map((b) => [b.id, b.name]));
        reviewsShowcase.hidden = false;
        reviewsShowcase.replaceChildren(
          el('h2', {}, 'آراء العملاء'),
          el('ul', { class: 'rows' },
            recentReviews.map((rev) =>
              el('li', { class: 'row' },
                el('div', { class: 'row-time' }, `★ ${rev.rating}/5`, el('small', {}, barberMap.get(rev.barberId) || '')),
                el('div', { class: 'row-info' },
                  el('p', {}, el('strong', {}, rev.customerName || 'عميل')),
                  rev.comment && el('p', { class: 'meta' }, rev.comment))))),
        );
      } else {
        reviewsShowcase.hidden = true;
      }
    }

    await render();
    api.subscribe(render);
  };
})(globalThis.Salon);
