(function (Salon) {
  Salon.pages.account = async () => {
    const {
      $,
      el,
      money,
      longDate,
      statusBadge,
      applySalonBranding,
      renderErrorState,
      renderLoginCard,
      renderPasswordForm,
    } = Salon.ui;
    const { time, api } = Salon;

    const root = $('#account-root');
    let currentUser = null;
    let pubData = null;

    function renderGuestView() {
      const regName = el('input', { type: 'text', name: 'name', maxLength: 60, autocomplete: 'name', required: true });
      const regPhone = el('input', { type: 'tel', name: 'phone', dir: 'ltr', inputMode: 'numeric', autocomplete: 'tel', required: true });
      const regPass = el('input', { type: 'password', name: 'password', dir: 'ltr', autocomplete: 'new-password', required: true });
      const regErr = el('p', { class: 'error', role: 'alert' });
      const regBtn = el('button', { type: 'submit', class: 'btn btn-outline', style: 'width:100%' }, 'تسجيل حساب عميل جديد');

      const regForm = el('form', { class: 'sheet login-sheet', noValidate: true },
        el('h2', {}, 'عميل جديد؟ سجل بالموبايل'),
        el('p', { class: 'hint' }, 'تقدر تحجز كزائر عادي، أو تعمل حساب لمتابعة زياراتك وحفظ حلاقك المفضل.'),
        el('div', { class: 'field' }, el('label', {}, 'الاسم', regName)),
        el('div', { class: 'field' }, el('label', {}, 'رقم الموبايل', regPhone)),
        el('div', { class: 'field' }, el('label', {}, 'كلمة المرور (6 حروف أو أرقام على الأقل)', regPass)),
        regErr,
        regBtn);

      regForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        regErr.textContent = '';
        regBtn.disabled = true;
        const res = await api.post('/api/auth/register/customer', {
          name: regName.value,
          phone: regPhone.value,
          password: regPass.value,
        });
        regBtn.disabled = false;
        if (!res.ok) {
          regErr.textContent = res.message;
          return;
        }
        currentUser = res.user;
        await render();
      });

      const loginCard = renderLoginCard({
        title: 'دخول حسابي',
        subtitle: 'ادخل برقم موبايلك أو اسم المستخدم وكلمة المرور.',
        onSuccess: async (user) => {
          currentUser = user;
          await render();
        },
      });

      const adminCard = renderLoginCard({
        title: 'دخول الأدمن',
        subtitle: 'لصاحب الصالون فقط.',
        onSuccess: async (user) => {
          currentUser = user;
          await render();
        },
      });

      const body = el('div', {});
      const customerBtn = el('button', { type: 'button' }, 'حساب عميل');
      const adminBtn = el('button', { type: 'button' }, 'حساب أدمن');
      const show = (isAdmin) => {
        customerBtn.className = isAdmin ? 'btn btn-outline' : 'btn';
        adminBtn.className = isAdmin ? 'btn' : 'btn btn-outline';
        customerBtn.setAttribute('aria-pressed', String(!isAdmin));
        adminBtn.setAttribute('aria-pressed', String(isAdmin));
        body.replaceChildren(...(isAdmin ? [adminCard] : [loginCard, regForm]));
      };
      customerBtn.onclick = () => show(false);
      adminBtn.onclick = () => show(true);
      show(false);

      root.replaceChildren(
        el('h1', {}, 'تسجيل الدخول'),
        el('div', { class: 'actions' }, customerBtn, adminBtn),
        body,
      );
    }

    async function renderLoggedIn() {
      if (currentUser.mustChangePassword) {
        root.replaceChildren(
          el('h1', {}, 'تغيير كلمة المرور المؤقتة'),
          el('div', { class: 'sheet' },
            el('p', { class: 'notice notice-warn' }, 'المدير عمل إعادة تعيين لكلمة المرور. غيّرها دلوقتي علشان تكمل استخدام حسابك.'),
            renderPasswordForm(async () => {
              const me = await api.get('/api/auth/me');
              if (me.ok) currentUser = me.user;
              await render();
            })),
        );
        return;
      }

      if (currentUser.role === 'admin') {
        location.assign('/?page=admin');
        return;
      }

      if (currentUser.role !== 'customer') {
        const portal = currentUser.role === 'admin' ? '/?page=admin' : currentUser.role === 'cashier' ? '/?page=cashier' : '/?page=barber';
        root.replaceChildren(
          el('h1', {}, 'حسابي'),
          el('div', { class: 'sheet' },
            el('p', {}, `أنت مسجل دخول باسم `, el('strong', {}, currentUser.displayName), ` (${currentUser.role}).`),
            el('div', { class: 'actions' },
              el('a', { class: 'btn', href: portal }, 'فتح لوحة شغلي'),
              el('button', {
                type: 'button',
                class: 'btn btn-danger',
                onclick: async () => {
                  await api.post('/api/auth/logout');
                  currentUser = null;
                  await render();
                },
              }, 'تسجيل الخروج'))),
        );
        return;
      }

      const res = await api.get('/api/customer/dashboard');
      if (!res.ok) {
        if (res.error === 'AUTH_REQUIRED') {
          currentUser = null;
          await render();
          return;
        }
        renderErrorState(res.message);
        return;
      }

      const data = res.data;
      const { profile, loyalty, barbers, services, appointments, reviewsByAppointmentId = {}, stats } = data;
      const barberName = (id) => barbers.find((b) => b.id === id)?.name || '';
      const serviceName = (id) => services.find((s) => s.id === id)?.name || '';

      // Profile form
      const nameIn = el('input', { type: 'text', value: profile.displayName, maxLength: 60 });
      const favSel = el('select', {},
        el('option', { value: '' }, 'بدون تفضيل (اختار كل مرة)'),
        ...barbers.filter((b) => b.isActive).map((b) => el('option', { value: String(b.id), selected: profile.favoriteBarberId === b.id }, b.name)));
      const profErr = el('p', { class: 'error', role: 'alert' });
      const profSaved = el('p', { class: 'saved', role: 'status' });
      const profForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field' }, el('label', {}, 'الاسم', nameIn)),
        el('div', { class: 'field' }, el('label', {}, 'الحلاق المفضل', favSel)),
        el('button', { type: 'submit', class: 'btn btn-small' }, 'حفظ البيانات'),
        profErr,
        profSaved);
      profForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        profErr.textContent = '';
        profSaved.textContent = '';
        const up = await api.put('/api/customer/profile', {
          displayName: nameIn.value,
          favoriteBarberId: favSel.value ? Number(favSel.value) : null,
        });
        if (!up.ok) { profErr.textContent = up.message; return; }
        profSaved.textContent = 'تم حفظ بياناتك وحلاقك المفضل.';
        await render();
      });

      // Claim old booking form (requires BOTH code and phone)
      const claimCode = el('input', { type: 'text', inputMode: 'numeric', maxLength: 6, dir: 'ltr', placeholder: 'مثال: 100001' });
      const claimPhone = el('input', { type: 'tel', inputMode: 'numeric', dir: 'ltr', value: profile.phone || '' });
      const claimErr = el('p', { class: 'error', role: 'alert' });
      const claimSaved = el('p', { class: 'saved', role: 'status' });
      const claimForm = el('form', { class: 'editor', noValidate: true },
        el('div', { class: 'field' }, el('label', {}, 'رقم الحجز القديم', claimCode)),
        el('div', { class: 'field' }, el('label', {}, 'الموبايل اللي اتحجز بيه', claimPhone)),
        el('button', { type: 'submit', class: 'btn btn-outline btn-small' }, 'ربط الحجز بحسابي'),
        claimErr,
        claimSaved);
      claimForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        claimErr.textContent = '';
        claimSaved.textContent = '';
        const up = await api.post('/api/customer/claim-booking', {
          code: claimCode.value,
          phone: claimPhone.value,
        });
        if (!up.ok) { claimErr.textContent = up.message; return; }
        claimSaved.textContent = 'تم ربط الحجز بحسابك بنجاح.';
        claimCode.value = '';
        await render();
      });

      const apptCards = appointments.map((a) => {
        const svcIds = Array.isArray(a.serviceIds) && a.serviceIds.length ? a.serviceIds : [a.serviceId];
        const svcNames = Array.isArray(a.services) && a.services.length
          ? a.services.map((s) => s.serviceName).join(' + ')
          : serviceName(a.serviceId);
        const actions = [];
        if (a.canCancel) {
          actions.push(el('button', {
            type: 'button',
            class: 'btn btn-danger btn-small',
            onclick: async () => {
              if (!confirm(`متأكد تلغي الحجز رقم ${a.code}؟`)) return;
              const resC = await api.post(`/api/customer/bookings/${a.id}/cancel`);
              if (resC.ok) await render();
            },
          }, 'إلغاء'));
        }
        actions.push(el('button', {
          type: 'button',
          class: 'btn btn-outline btn-small',
          onclick: () => {
            try {
              sessionStorage.setItem('salon-draft', JSON.stringify({
                serviceIds: svcIds,
                serviceId: svcIds[0],
                barberId: a.barberId,
                name: profile.displayName,
                phone: profile.phone,
              }));
            } catch {}
            location.href = `/?page=booking&services=${svcIds.join(',')}&barber=${a.barberId}`;
          },
        }, 'إعادة نفس الحجز'));

        return el('li', { class: `row${a.status === 'cancelled' ? ' is-cancelled' : ''}` },
          el('div', { class: 'row-time' }, time.format12(a.start), el('small', {}, longDate(a.date))),
          el('div', { class: 'row-info' },
            el('p', {}, el('strong', {}, svcNames), ' ', statusBadge(a.status)),
            el('p', { class: 'meta' }, `مع ${barberName(a.barberId)} • ${money(a.pricePiasters)} • كود ${a.code}`),
            a.notes && el('p', { class: 'meta' }, `ملاحظة: ${a.notes}`),
            Salon.ui.renderReviewBox({
              existingReview: reviewsByAppointmentId[a.id] || null,
              canReview: a.status === 'done' && !reviewsByAppointmentId[a.id],
              payloadBase: { appointmentId: a.id },
              onSaved: () => render(),
            })),
          el('div', { class: 'row-action' }, actions));
      });

      const loyaltyBanner = loyalty?.enabled
        ? el('div', { class: 'loyalty-banner' },
            el('strong', {}, `برنامج الولاء: ${loyalty.stamps} / ${loyalty.targetVisits} زيارة `),
            loyalty.rewardReady
              ? el('span', { class: 'status status-done' }, 'مكافأتك جاهزة في الفاتورة الجاية!')
              : el('span', { class: 'hint' }, `باقي لك ${Math.max(0, loyalty.targetVisits - loyalty.stamps)} زيارة على المكافأة`))
        : null;

      root.replaceChildren(
        el('div', { class: 'user-bar' },
          el('div', { class: 'user-bar-info' },
            el('strong', {}, profile.displayName),
            el('span', { class: 'status status-confirmed', dir: 'ltr' }, profile.phone)),
          el('div', { class: 'user-bar-actions' },
            el('a', { class: 'btn btn-small', href: '/?page=booking' }, 'حجز جديد'),
            el('button', {
              type: 'button',
              class: 'btn btn-outline btn-small',
              onclick: async () => {
                await api.post('/api/auth/logout');
                currentUser = null;
                await render();
              },
            }, 'تسجيل الخروج'))),
        loyaltyBanner,
        el('div', { class: 'stats-grid' },
          el('div', { class: 'stat-card' }, el('span', {}, 'زيارات مكتملة'), el('strong', {}, String(stats.totalVisits))),
          el('div', { class: 'stat-card' }, el('span', {}, 'مواعيد جاية'), el('strong', {}, String(stats.upcomingCount))),
          el('div', { class: 'stat-card' }, el('span', {}, 'نقاط الولاء'), el('strong', {}, String(profile.loyaltyStamps)))),
        el('section', { class: 'sheet' },
          el('h2', {}, 'تاريخ زياراتي وحجوزاتي'),
          el('ul', { class: 'rows' }, ...(apptCards.length ? apptCards : [el('li', { class: 'empty' }, 'لسه مفيش حجوزات مربوطة بحسابك.')]))),
        el('section', { class: 'sheet' },
          el('h2', {}, 'ربط حجز قديم بحسابي'),
          el('p', { class: 'hint' }, 'لازم تكتب رقم الحجز والموبايل مع بعض علشان نتحقق من ملكية الحجز.'),
          claimForm),
        el('section', { class: 'sheet' },
          el('h2', {}, 'بياناتي والحلاق المفضل'),
          profForm),
        el('section', { class: 'sheet' },
          el('h2', {}, 'تغيير كلمة المرور'),
          renderPasswordForm()),
      );
    }

    async function render() {
      if (!currentUser) {
        renderGuestView();
      } else {
        await renderLoggedIn();
      }
    }

    const pub = await api.get('/api/public');
    if (pub.ok && pub.setupCompleted && pub.data) {
      pubData = pub.data;
      applySalonBranding(pubData.salon);
    }
    const me = await api.get('/api/auth/me');
    if (me.ok) {
      if (!me.setupCompleted) {
        location.replace('/?page=setup');
        return;
      }
      currentUser = me.user;
    }
    await render();
  };
})(globalThis.Salon);
