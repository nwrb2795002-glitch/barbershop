(function (Salon) {
  Salon.pages.setup = async () => {
    const { $, el } = Salon.ui;
    const { time, validation, api } = Salon;

    const root = $('#setup-root');
    const field = (label, control, cls = '') =>
      el('div', { class: `field ${cls}` }, el('label', {}, label, control));

    // Step 1: Salon Data
    const salonName = el('input', { type: 'text', placeholder: 'مثال: صالون المعلّم', required: true });
    const salonAddress = el('input', { type: 'text', placeholder: 'مثال: 12 شارع الجمهورية، المنصورة', required: true });
    const salonAbout = el('input', { type: 'text', placeholder: 'وصف قصير يظهر للعملاء (اختياري)', maxLength: 200 });
    const salonPhone = el('input', { type: 'tel', dir: 'ltr', placeholder: '01000000000' });
    const slotStep = el('select', {},
      [5, 10, 15, 30].map((v) => el('option', { value: String(v), selected: v === 15 }, `كل ${v} دقيقة`)));
    const maxDays = el('input', { type: 'number', value: '14', min: '1', max: '60' });
    const maxOpen = el('input', { type: 'number', value: '2', min: '1', max: '10' });

    // Step 2: Admin Account
    const adminDisplay = el('input', { type: 'text', placeholder: 'الاسم اللي يظهر في النظام', required: true });
    const adminUser = el('input', { type: 'text', dir: 'ltr', placeholder: 'admin', required: true });
    const adminPhone = el('input', { type: 'tel', dir: 'ltr', placeholder: '01xxxxxxxxx (اختياري)' });
    const adminPass = el('input', { type: 'password', dir: 'ltr', placeholder: '6 حروف أو أرقام على الأقل', required: true });
    const adminPass2 = el('input', { type: 'password', dir: 'ltr', placeholder: 'تأكيد كلمة المرور', required: true });
    const alsoBarberCheck = el('input', { type: 'checkbox' });
    const adminSpec = el('input', { type: 'text', placeholder: 'التخصص (اختياري)' });
    const adminSpecWrap = field('تخصص المدير كحلاق', adminSpec);
    adminSpecWrap.hidden = true;
    alsoBarberCheck.addEventListener('change', () => {
      adminSpecWrap.hidden = !alsoBarberCheck.checked;
    });

    // Step 3: Services
    const serviceRows = [
      { name: 'قص شعر', durationMin: '30', price: '100' },
      { name: 'تهذيب دقن', durationMin: '20', price: '60' },
      { name: 'قص شعر ودقن', durationMin: '45', price: '150' },
    ];
    const servicesBox = el('div');

    function renderServiceRows() {
      servicesBox.replaceChildren(
        ...serviceRows.map((row, idx) => {
          const nameIn = el('input', { type: 'text', value: row.name, placeholder: 'اسم الخدمة' });
          const durIn = el('input', { type: 'number', value: row.durationMin, min: '5', max: '240', step: '5' });
          const priceIn = el('input', { type: 'number', value: row.price, min: '0', step: '0.5' });
          nameIn.addEventListener('input', () => { row.name = nameIn.value; });
          durIn.addEventListener('input', () => { row.durationMin = durIn.value; });
          priceIn.addEventListener('input', () => { row.price = priceIn.value; });
          return el('div', { class: 'editor' },
            field('الخدمة', nameIn, 'grow'),
            field('المدة (دقيقة)', durIn),
            field('السعر (ج.م)', priceIn),
            serviceRows.length > 1 && el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: () => {
                serviceRows.splice(idx, 1);
                renderServiceRows();
              },
            }, 'حذف'));
        }),
      );
    }

    // Step 4: Barbers
    const barberRows = [{ name: '', specialty: '' }];
    const barbersBox = el('div');

    function renderBarberRows() {
      barbersBox.replaceChildren(
        ...barberRows.map((row, idx) => {
          const nameIn = el('input', { type: 'text', value: row.name, placeholder: 'اسم الحلاق (مثلاً: حسن)' });
          const specIn = el('input', { type: 'text', value: row.specialty, placeholder: 'التخصص (اختياري)' });
          nameIn.addEventListener('input', () => { row.name = nameIn.value; });
          specIn.addEventListener('input', () => { row.specialty = specIn.value; });
          return el('div', { class: 'editor' },
            field('اسم الحلاق', nameIn),
            field('التخصص', specIn),
            barberRows.length > 1 && el('button', {
              type: 'button',
              class: 'btn btn-danger btn-small',
              onclick: () => {
                barberRows.splice(idx, 1);
                renderBarberRows();
              },
            }, 'حذف'));
        }),
      );
    }

    // Step 5: Working hours (supporting after midnight up to 6 AM next day)
    function makeOpenSelect(val) {
      const opts = [];
      for (let m = 6 * 60; m < 24 * 60; m += 30) {
        opts.push(el('option', { value: String(m), selected: m === val }, time.format12(m)));
      }
      return el('select', {}, opts);
    }

    function makeCloseSelect(val) {
      const opts = [];
      for (let m = 6 * 60 + 30; m <= 30 * 60; m += 30) {
        opts.push(el('option', { value: String(m), selected: m === val }, time.format12(m, { markOvernight: true })));
      }
      return el('select', {}, opts);
    }

    const hourRows = time.DAY_NAMES.map((dayName, idx) => {
      const openSel = makeOpenSelect(12 * 60);
      const closeSel = makeCloseSelect(24 * 60);
      const closedCheck = el('input', { type: 'checkbox', checked: idx === 1 });
      return {
        node: el('div', { class: 'editor' },
          el('span', { class: 'day-name' }, dayName),
          field('من', openSel),
          field('لحد', closeSel),
          el('label', { class: 'check' }, closedCheck, 'إجازة')),
        read: () => ({
          isClosed: closedCheck.checked,
          open: Number(openSel.value),
          close: Number(closeSel.value),
        }),
      };
    });

    renderServiceRows();
    renderBarberRows();

    const errorEl = el('p', { class: 'error', role: 'alert' });
    const submitBtn = el('button', { type: 'submit', class: 'btn', style: 'width:100%' }, 'اعتماد الإعداد وتشغيل الصالون');

    const form = el('form', { noValidate: true },
      el('section', { class: 'sheet' },
        el('h2', {}, '1. بيانات الصالون'),
        field('اسم الصالون', salonName),
        field('العنوان', salonAddress),
        field('وصف مختصر', salonAbout),
        field('موبايل الصالون', salonPhone),
        el('div', { class: 'toolbar' },
          field('تقسيم المواعيد', slotStep),
          field('أقصى حجز مسبق (أيام)', maxDays)),
        field('أقصى عدد حجوزات مفتوحة لنفس الرقم', maxOpen)),

      el('section', { class: 'sheet' },
        el('h2', {}, '2. حساب المدير'),
        field('اسم المدير', adminDisplay),
        field('اسم المستخدم للدخول', adminUser),
        field('موبايل المدير (اختياري)', adminPhone),
        field('كلمة المرور', adminPass),
        field('تأكيد كلمة المرور', adminPass2),
        el('label', { class: 'check', style: 'display:flex; align-items:center; gap:8px; margin-bottom:var(--space-3)' }, alsoBarberCheck, 'المدير يشتغل حلاق كمان من نفس الحساب'),
        adminSpecWrap),

      el('section', { class: 'sheet' },
        el('h2', {}, '3. الخدمات والأسعار المبدئية'),
        servicesBox,
        el('button', {
          type: 'button',
          class: 'btn btn-outline btn-small',
          onclick: () => {
            serviceRows.push({ name: '', durationMin: '30', price: '100' });
            renderServiceRows();
          },
        }, '+ إضافة خدمة')),

      el('section', { class: 'sheet' },
        el('h2', {}, '4. الحلاقين'),
        el('p', { class: 'hint', style: 'text-align:start; margin-bottom:var(--space-3)' }, 'أضف حلاق واحد على الأقل (أو فعّل خيار أن المدير يشتغل حلاق). الحلاقين يقدروا يسجلوا حساباتهم بعد كده بموافقتك.'),
        barbersBox,
        el('button', {
          type: 'button',
          class: 'btn btn-outline btn-small',
          onclick: () => {
            barberRows.push({ name: '', specialty: '' });
            renderBarberRows();
          },
        }, '+ إضافة حلاق')),

      el('section', { class: 'sheet' },
        el('h2', {}, '5. مواعيد العمل (يدعم السهر بعد نص الليل)'),
        hourRows.map((h) => h.node)),

      el('div', { style: 'margin-top:var(--space-4)' }, errorEl, submitBtn),
    );

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorEl.textContent = '';

      if (adminPass.value !== adminPass2.value) {
        errorEl.textContent = 'كلمتا المرور مش متطابقتين.';
        return;
      }

      const servicesPayload = serviceRows.map((r) => ({
        name: r.name,
        durationMin: Number(r.durationMin),
        pricePiasters: validation.egpToPiasters(r.price),
      }));

      const barbersPayload = barberRows
        .filter((r) => validation.cleanName(r.name))
        .map((r) => ({ name: r.name, specialty: r.specialty }));

      submitBtn.disabled = true;
      const res = await api.post('/api/setup', {
        salon: {
          name: salonName.value,
          address: salonAddress.value,
          about: salonAbout.value,
          phone: salonPhone.value,
          slotStep: Number(slotStep.value),
          maxDaysAhead: Number(maxDays.value),
          maxOpenBookingsPerPhone: Number(maxOpen.value),
        },
        admin: {
          displayName: adminDisplay.value,
          username: adminUser.value,
          phone: adminPhone.value,
          password: adminPass.value,
          alsoBarber: alsoBarberCheck.checked,
          barberSpecialty: adminSpec.value,
        },
        services: servicesPayload,
        barbers: barbersPayload,
        workingHours: hourRows.map((h) => h.read()),
      });
      submitBtn.disabled = false;

      if (!res.ok) {
        errorEl.textContent = res.message;
        return;
      }

      location.replace('/?page=admin');
    });

    // Fresh machine restore from backup (.zip)
    const restoreInput = el('input', { type: 'file', accept: '.zip,application/zip' });
    const restoreErr = el('p', { class: 'error', role: 'alert' });
    const restoreBtn = el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'استرجاع من نسخة احتياطية (.zip)');
    const restoreCard = el('details', { class: 'sheet', style: 'margin-bottom:var(--space-4)' },
      el('summary', { style: 'cursor:pointer; font-weight:700' }, 'نقل البيانات من جهاز تاني؟ استرجع نسخة احتياطية جاهزة'),
      el('form', { class: 'editor', noValidate: true, style: 'margin-top:var(--space-3)' },
        el('div', { class: 'field grow' }, el('label', {}, 'ملف النسخة الاحتياطية (.zip)', restoreInput)),
        restoreBtn,
        restoreErr));
    restoreCard.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      restoreErr.textContent = '';
      const file = restoreInput.files?.[0];
      if (!file) { restoreErr.textContent = 'اختار ملف .zip الأول.'; return; }
      restoreBtn.disabled = true;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const res = await api.post('/api/setup/restore', { archiveBase64: btoa(binary) });
        if (!res.ok) { restoreErr.textContent = res.message; return; }
        location.replace('/?page=admin');
      } catch {
        restoreErr.textContent = 'تعذر قراءة ملف النسخة الاحتياطية.';
      } finally {
        restoreBtn.disabled = false;
      }
    });

    root.replaceChildren(restoreCard, form);
  };
})(globalThis.Salon);
