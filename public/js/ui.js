(function (Salon) {
  const $ = (selector, root = document) => root.querySelector(selector);

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else if (key in node) node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  }

  const money = (piasters) => Salon.validation.formatMoney(piasters);
  const longDate = (key) => Salon.time.longDate(key);

  function summaryRows(db, appointment) {
    const nameOf = (rows, id) => rows.find((row) => row.id === id)?.name ?? '';
    const serviceLabel = Array.isArray(appointment.services) && appointment.services.length
      ? appointment.services.map((s) => s.serviceName).join(' + ')
      : nameOf(db.services, appointment.serviceId);
    const rows = [
      ['الخدمة', serviceLabel],
      ['الحلاق', nameOf(db.barbers, appointment.barberId)],
      ['اليوم', longDate(appointment.date)],
      ['الساعة', Salon.time.format12(appointment.start, { markOvernight: true })],
      ['المدة', `${appointment.duration} دقيقة`],
      ['السعر', money(appointment.pricePiasters)],
      ['الاسم', appointment.customerName],
      ['الموبايل', appointment.phone],
    ];
    const paidOnline = appointment.depositStatus === 'verified' && Salon.booking.PAY_METHODS.has(appointment.depositMethod) &&
      appointment.depositRequiredPiasters >= appointment.pricePiasters;
    if (paidOnline) {
      rows.push(['الدفع', appointment.status === 'cancelled'
        ? `${money(appointment.depositRequiredPiasters)} هيترجعلك`
        : `مدفوع ${money(appointment.depositRequiredPiasters)}`]);
      rows.push(['رقم العملية', appointment.depositReference]);
    } else if (appointment.depositRequiredPiasters > 0) {
      const depMap = {
        none: 'مطلوب دفع العربون',
        pending_verification: 'مستني مراجعة الإدارة',
        verified: 'تم تأكيد العربون',
        rejected: 'مرفوض',
      };
      rows.push(['العربون المطلوب', `${money(appointment.depositRequiredPiasters)} (${depMap[appointment.depositStatus] || appointment.depositStatus})`]);
    }
    return rows;
  }

  const definitionList = (rows) =>
    el('dl', { class: 'review' }, rows.map(([term, value]) => el('div', {}, el('dt', {}, term), el('dd', {}, value))));

  const statusBadge = (status) =>
    el('span', { class: `status status-${status}` }, Salon.booking.STATUSES[status] || status);

  function applySalonBranding(salon) {
    if (!salon?.name) return;
    const brand = $('.brand');
    if (brand) brand.textContent = salon.name;
    const footerBrand = $('.footer-brand');
    if (footerBrand) footerBrand.textContent = salon.name;
  }

  function isDark() {
    const chosen = document.documentElement.dataset.theme;
    return chosen ? chosen === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function setupThemeToggle() {
    const button = $('.theme-toggle');
    if (!button || button.dataset.bound) return;
    button.dataset.bound = '1';
    const label = () => (button.textContent = isDark() ? 'فاتح' : 'غامق');
    button.addEventListener('click', () => {
      const next = isDark() ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('salon-theme', next); } catch {}
      label();
    });
    label();
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderErrorState(message) {
    $('main').replaceChildren(
      el('p', { class: 'wrap notice notice-warn', role: 'alert' }, message || Salon.validation.MESSAGES.STORAGE),
    );
  }

  function saveRecent(key, entry, matchKey = 'code') {
    try {
      const list = JSON.parse(localStorage.getItem(key) || '[]');
      const filtered = list.filter((item) => item[matchKey] !== entry[matchKey]);
      filtered.unshift(entry);
      localStorage.setItem(key, JSON.stringify(filtered.slice(0, 8)));
    } catch {}
  }

  function loadRecent(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function renderLoginCard({ title, subtitle, defaultHint, onSuccess }) {
    const error = el('p', { class: 'error', role: 'alert' });
    const submitBtn = el('button', { type: 'submit', class: 'btn', style: 'width:100%' }, 'دخول');
    const userField = el('input', { type: 'text', name: 'username', autocomplete: 'username', dir: 'ltr', required: true });
    const passField = el('input', { type: 'password', name: 'password', autocomplete: 'current-password', dir: 'ltr', required: true });

    const form = el('form', { class: 'sheet login-sheet', noValidate: true },
      el('h2', {}, title),
      subtitle && el('p', { class: 'hint' }, subtitle),
      defaultHint && el('p', { class: 'notice' }, defaultHint),
      el('div', { class: 'field' }, el('label', {}, 'اسم المستخدم أو الموبايل', userField)),
      el('div', { class: 'field' }, el('label', {}, 'كلمة المرور', passField)),
      error,
      submitBtn);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      submitBtn.disabled = true;
      const res = await Salon.api.post('/api/auth/login', {
        username: userField.value.trim(),
        password: passField.value,
      });
      submitBtn.disabled = false;
      if (!res.ok) {
        error.textContent = res.message;
        return;
      }
      onSuccess(res.user);
    });

    return form;
  }

  function renderPasswordForm(onUpdated) {
    const error = el('p', { class: 'error', role: 'alert' });
    const saved = el('p', { class: 'saved', role: 'status' });
    const currentInput = el('input', { type: 'password', name: 'currentPassword', autocomplete: 'current-password', dir: 'ltr' });
    const nextInput = el('input', { type: 'password', name: 'newPassword', autocomplete: 'new-password', dir: 'ltr' });

    const form = el('form', { class: 'editor', noValidate: true },
      el('div', { class: 'field' }, el('label', {}, 'كلمة المرور الحالية', currentInput)),
      el('div', { class: 'field' }, el('label', {}, 'كلمة المرور الجديدة', nextInput)),
      el('button', { type: 'submit', class: 'btn btn-small' }, 'تحديث كلمة المرور'),
      error,
      saved);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      saved.textContent = '';
      const res = await Salon.api.post('/api/auth/password', {
        currentPassword: currentInput.value,
        newPassword: nextInput.value,
      });
      if (!res.ok) {
        error.textContent = res.message;
        return;
      }
      form.reset();
      saved.textContent = 'تم تحديث كلمة المرور بنجاح.';
      if (onUpdated) onUpdated();
    });

    return form;
  }

  function shrinkImage(file, maxDim = 900, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(file);
      image.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(image.width, image.height));
        const canvas = el('canvas', {
          width: Math.round(image.width * scale),
          height: Math.round(image.height * scale),
        });
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('IMAGE_ERROR'));
      };
      image.src = url;
    });
  }

  function waButton(label, template, data, className = 'btn btn-outline btn-small wa-link') {
    const url = Salon.retention ? Salon.retention.whatsAppLink(template, data) : '';
    if (!url) return null;
    return el('a', { href: url, target: '_blank', rel: 'noopener', class: className }, label);
  }

  function renderReviewBox({ existingReview, canReview, payloadBase, onSaved }) {
    if (existingReview) {
      const stars = '★'.repeat(existingReview.rating) + '☆'.repeat(5 - existingReview.rating);
      return el('div', { class: 'notice', style: 'margin-top:var(--space-2)' },
        el('strong', {}, `تقييمك: ${stars} (${existingReview.rating}/5)`),
        existingReview.comment && el('p', { style: 'margin:4px 0 0' }, existingReview.comment));
    }
    if (!canReview) return null;

    const ratingSel = el('select', { name: 'rating' },
      el('option', { value: '5' }, '★★★★★ (5 ممتاز)'),
      el('option', { value: '4' }, '★★★★☆ (4 جيد جداً)'),
      el('option', { value: '3' }, '★★★☆☆ (3 مقبول)'),
      el('option', { value: '2' }, '★★☆☆☆ (2 ضعيف)'),
      el('option', { value: '1' }, '★☆☆☆☆ (1 سيء)'));
    const commentIn = el('input', { type: 'text', maxLength: 300, placeholder: 'رأيك في الخدمة والحلاق (اختياري)' });
    const err = el('p', { class: 'error', role: 'alert' });
    const btn = el('button', { type: 'submit', class: 'btn btn-small' }, 'إرسال التقييم');

    const form = el('form', { class: 'editor', noValidate: true, style: 'margin-top:var(--space-2)' },
      el('div', { class: 'day-name' }, 'قيّم زيارتك'),
      el('div', { class: 'field' }, el('label', {}, 'التقييم', ratingSel)),
      el('div', { class: 'field grow' }, el('label', {}, 'تعليقك', commentIn)),
      btn,
      err);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      const res = await Salon.api.post('/api/reviews', {
        ...payloadBase,
        rating: Number(ratingSel.value),
        comment: commentIn.value,
      });
      btn.disabled = false;
      if (!res.ok) { err.textContent = res.message; return; }
      if (onSaved) onSaved(res.review);
    });
    return form;
  }

  Salon.ui = {
    $,
    el,
    money,
    longDate,
    summaryRows,
    definitionList,
    statusBadge,
    applySalonBranding,
    setupThemeToggle,
    escapeHtml,
    renderErrorState,
    saveRecent,
    loadRecent,
    renderLoginCard,
    renderPasswordForm,
    shrinkImage,
    waButton,
    renderReviewBox,
  };
})(globalThis.Salon);
