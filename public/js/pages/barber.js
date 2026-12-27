(function (Salon) {
  Salon.pages.barber = async () => {
    const { $, el, money, longDate, statusBadge, applySalonBranding, renderLoginCard, renderPasswordForm } = Salon.ui;
    const { time, booking, queue, api } = Salon;

    let currentUser = null;
    let selectedDate = time.toDateKey(new Date());
    let selectedBarberId = '';
    let initializedDate = false;

    const authBox = $('#barber-auth');
    const appBox = $('#barber-app');
    const tabs = [...appBox.querySelectorAll('[role="tab"]')];

    function selectTab(tab) {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        $(`#${item.getAttribute('aria-controls')}`).hidden = !selected;
      }
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => selectTab(tab));
      tab.addEventListener('keydown', (event) => {
        const move = { ArrowLeft: 1, ArrowRight: -1 }[event.key];
        if (!move) return;
        const next = tabs[(index + move + tabs.length) % tabs.length];
        next.focus();
        selectTab(next);
      });
    });

    async function loadDashboard() {
      if (!currentUser) return;
      const query = new URLSearchParams();
      if (initializedDate && selectedDate) query.set('date', selectedDate);
      if (currentUser.role === 'admin' && selectedBarberId) query.set('barberId', selectedBarberId);
      const res = await api.get(`/api/barber/dashboard?${query.toString()}`);
      if (!res.ok) {
        if (res.error === 'AUTH_REQUIRED') {
          currentUser = null;
          renderView();
        }
        return;
      }

      if (!initializedDate) {
        initializedDate = true;
        selectedDate = res.date;
        $('#barber-date').value = selectedDate;
      }

      applySalonBranding(res.salon);
      const serviceName = (id) => res.services.find((s) => s.id === id)?.name || '';

      if (currentUser.role === 'admin') {
        const pub = await api.get('/api/public');
        if (pub.ok && pub.data) {
          const switcher = $('#barber-switcher');
          const sel = $('#barber-select');
          switcher.hidden = false;
          sel.replaceChildren(...pub.data.barbers.map((b) => el('option', { value: String(b.id) }, b.name)));
          sel.value = String(res.barber.id);
          selectedBarberId = String(res.barber.id);
        }
      } else {
        $('#barber-switcher').hidden = true;
      }

      $('#barber-user-bar').replaceChildren(
        el('div', { class: 'user-bar-info' },
          el('strong', {}, res.barber.name),
          el('span', { class: 'status status-confirmed' }, currentUser.role === 'admin' ? 'مدير النظام' : 'حلاق')),
        el('div', { class: 'user-bar-actions' },
          currentUser.role === 'admin' && el('a', { class: 'btn btn-outline btn-small', href: '/?page=admin' }, 'لوحة المدير'),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-small',
            onclick: async () => {
              await api.post('/api/auth/logout');
              currentUser = null;
              renderView();
            },
          }, 'تسجيل الخروج')),
      );

      const st = res.statement || {};
      $('#barber-stats').replaceChildren(
        el('div', { class: 'stat-card' }, el('span', {}, 'مواعيد اليوم'), el('strong', {}, String(res.summary.booked))),
        el('div', { class: 'stat-card' }, el('span', {}, 'في الطابور'), el('strong', {}, String(res.summary.queueActive || 0))),
        el('div', { class: 'stat-card' }, el('span', {}, 'عمولتك + إكراميات اليوم'), el('strong', {}, money(res.stats.todayCommissionPiasters ?? res.stats.todayEarnedPiasters))),
        el('div', { class: 'stat-card' }, el('span', {}, 'صافي مستحق (30 يوم)'), el('strong', {}, money(res.stats.monthNetPayablePiasters ?? res.stats.monthEarnedPiasters))),
        el('div', { class: 'stat-card' }, el('span', {}, 'طلبات منتظرة'), el('strong', {}, String(res.stats.pendingRequests))),
      );

      let stmtBox = $('#barber-statement-box');
      if (!stmtBox) {
        stmtBox = el('div', { id: 'barber-statement-box', class: 'sheet', style: 'margin-bottom:var(--space-3)' });
        $('#barber-stats').after(stmtBox);
      }
      stmtBox.replaceChildren(
        el('h2', {}, 'ملخص حسابك آخر 30 يوم'),
        Salon.ui.definitionList([
          ['صافي شغل الخدمات', money(st.servicesRevenuePiasters || 0)],
          ['عمولة الخدمات', money(st.serviceCommissionPiasters || 0)],
          ['الإكراميات', money(st.tipsPiasters || 0)],
          ['المكافآت', money(st.bonusesPiasters || 0)],
          ['السلف والخصومات والمنصرف', money((st.advancesPiasters || 0) + (st.deductionsPiasters || 0) + (st.payoutsPiasters || 0))],
          ['صافي المستحق', money(st.netPayablePiasters || 0)],
        ]),
      );

      const timeline = [
        ...res.appointments.map((a) => ({
          kind: 'appointment',
          sortMin: a.start,
          item: a,
        })),
        ...(res.queueEntries || []).map((q) => ({
          kind: 'queue',
          sortMin: q.estimatedStart ?? q.joinedAtMin,
          item: q,
        })),
      ].sort((a, b) => a.sortMin - b.sortMin);

      // One-handed current & next client hero cards
      const focusBox = $('#barber-focus-cards');
      if (focusBox) {
        const activeItems = timeline.filter(({ kind, item }) =>
          kind === 'appointment'
            ? ['in_progress', 'confirmed'].includes(item.status)
            : ['in_progress', 'called', 'waiting'].includes(item.status));
        const inProgIdx = activeItems.findIndex(({ item }) => item.status === 'in_progress');
        const currentEntry = inProgIdx >= 0 ? activeItems[inProgIdx] : activeItems[0] || null;
        const nextEntry = activeItems.find((entry) => entry !== currentEntry) || null;

        const runOneHandStatus = async (entry, nextStatus, btn) => {
          btn.disabled = true;
          const url = entry.kind === 'queue'
            ? `/api/barber/queue/${entry.item.id}/status`
            : `/api/barber/appointments/${entry.item.id}/status`;
          const up = await api.patch(url, { status: nextStatus });
          btn.disabled = false;
          $('#barber-status-error').textContent = up.ok ? '' : up.message;
          await loadDashboard();
        };

        const renderFocusCard = (entry, isCurrent) => {
          if (!entry) {
            return el('div', { class: 'focus-card' },
              el('span', { class: 'focus-label' }, isCurrent ? 'العميل الحالي' : 'العميل التالي'),
              el('p', { class: 'hint', style: 'text-align:start; margin:0' }, isCurrent ? 'الكرسي فاضي دلوقتي' : 'مفيش عميل بعده دلوقتي'));
          }
          const { kind, item } = entry;
          const svcLabel = kind === 'queue'
            ? (item.services || []).map((s) => s.serviceName).join(' + ')
            : (Array.isArray(item.services) && item.services.length ? item.services.map((s) => s.serviceName).join(' + ') : serviceName(item.serviceId));
          const timeLabel = kind === 'queue'
            ? `طابور #${item.dailyNumber}${item.estimatedStart !== undefined ? ` • ${time.format12(item.estimatedStart)}` : ''}`
            : `حجز ${time.format12(item.start)}`;

          const actionBtns = [];
          if (!item.isBilled && item.status === 'in_progress') {
            const doneBtn = el('button', { type: 'button', class: 'btn btn-lg-hand' }, 'خلّص الحلاقة ✓');
            doneBtn.addEventListener('click', () => runOneHandStatus(entry, 'done', doneBtn));
            actionBtns.push(doneBtn);
          } else if (!item.isBilled && ['confirmed', 'waiting', 'called'].includes(item.status)) {
            const startBtn = el('button', { type: 'button', class: 'btn btn-lg-hand' }, 'بدأ على الكرسي');
            startBtn.addEventListener('click', () => runOneHandStatus(entry, 'in_progress', startBtn));
            actionBtns.push(startBtn);
          }
          if (!item.isBilled && ['confirmed', 'waiting', 'called'].includes(item.status)) {
            const nsBtn = el('button', { type: 'button', class: 'btn btn-danger btn-small' }, 'ماحضرش');
            nsBtn.addEventListener('click', () => runOneHandStatus(entry, 'no_show', nsBtn));
            actionBtns.push(nsBtn);
          }

          return el('div', { class: `focus-card${item.status === 'in_progress' ? ' is-current' : ''}` },
            el('span', { class: 'focus-label' }, item.status === 'in_progress' ? 'على الكرسي دلوقتي' : (isCurrent ? 'العميل الحالي' : 'العميل التالي')),
            el('div', { class: 'focus-name' }, item.customerName),
            el('p', { class: 'meta', style: 'margin:0' }, `${svcLabel} • ${timeLabel} • ${money(item.pricePiasters)}`),
            el('div', { class: 'actions', style: 'margin-top:auto; flex-direction:column' }, actionBtns));
        };

        focusBox.replaceChildren(
          renderFocusCard(currentEntry, true),
          renderFocusCard(nextEntry, false),
        );
      }

      $('#barber-appointments').replaceChildren(
        ...(timeline.length
          ? timeline.map(({ kind, item }) => {
            if (kind === 'queue') {
              const svcLabel = (item.services || []).map((s) => s.serviceName).join(' + ');
              const qSel = el('select', { 'aria-label': `حالة تذكرة ${item.customerName}` },
                Object.entries(queue.QUEUE_STATUSES).map(([v, l]) => el('option', { value: v }, l)));
              qSel.value = item.status;
              qSel.addEventListener('change', async () => {
                const up = await api.patch(`/api/barber/queue/${item.id}/status`, { status: qSel.value });
                $('#barber-status-error').textContent = up.ok ? '' : up.message;
                await loadDashboard();
              });
              const quickBtns = [];
              if (item.status === 'waiting') {
                quickBtns.push(el('button', { type: 'button', class: 'btn btn-outline btn-small', onclick: async () => { await api.patch(`/api/barber/queue/${item.id}/status`, { status: 'called' }); await loadDashboard(); } }, 'نادي'));
              }
              if (item.status === 'waiting' || item.status === 'called') {
                quickBtns.push(el('button', { type: 'button', class: 'btn btn-small', onclick: async () => { await api.patch(`/api/barber/queue/${item.id}/status`, { status: 'in_progress' }); await loadDashboard(); } }, 'بدأ'));
              }
              if (item.status === 'in_progress') {
                quickBtns.push(el('button', { type: 'button', class: 'btn btn-small', onclick: async () => { await api.patch(`/api/barber/queue/${item.id}/status`, { status: 'done' }); await loadDashboard(); } }, 'خلص'));
              }
              if (item.phone && ['waiting', 'called'].includes(item.status)) {
                const waQ = Salon.ui.waButton('واتساب دورك قرب', 'queue_soon', {
                  salonName: res.salon.name,
                  customerName: item.customerName,
                  barberName: res.barber.name,
                  ticketCode: item.ticketCode,
                  phone: item.phone,
                });
                if (waQ) quickBtns.push(waQ);
              }
              return el('li', { class: `row${item.status === 'cancelled' ? ' is-cancelled' : ''}` },
                el('div', { class: 'row-time' },
                  item.estimatedStart !== undefined ? time.format12(item.estimatedStart) : `#${item.dailyNumber}`,
                  el('small', {}, `طابور #${item.dailyNumber} • ${item.ticketCode}`)),
                el('div', { class: 'row-info' },
                  el('p', {}, el('strong', {}, item.customerName), ' ',
                    el('span', { class: 'status status-confirmed' }, queue.QUEUE_STATUSES[item.status] || item.status)),
                  el('p', { class: 'meta' }, `${svcLabel} • ${money(item.pricePiasters)} (${item.duration} د)`),
                  item.phone && el('p', { class: 'meta' }, el('a', { href: `tel:${item.phone}`, dir: 'ltr' }, item.phone))),
                el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, ...quickBtns, qSel));
            }

            const a = item;
            const svcLabel = Array.isArray(a.services) && a.services.length
              ? a.services.map((s) => s.serviceName).join(' + ')
              : serviceName(a.serviceId);
            const statusSelect = el('select', { 'aria-label': `حالة ${a.customerName}`, disabled: a.isBilled },
              Object.entries(booking.STATUSES).map(([value, label]) => el('option', { value }, label)));
            statusSelect.value = a.status;
            statusSelect.addEventListener('change', async () => {
              const up = await api.patch(`/api/barber/appointments/${a.id}/status`, { status: statusSelect.value });
              $('#barber-status-error').textContent = up.ok ? '' : up.message;
              await loadDashboard();
            });
            const quickBtns = [];
            if (!a.isBilled && a.status === 'confirmed') {
              quickBtns.push(el('button', { type: 'button', class: 'btn btn-small', onclick: async () => { await api.patch(`/api/barber/appointments/${a.id}/status`, { status: 'in_progress' }); await loadDashboard(); } }, 'بدأ'));
            }
            if (!a.isBilled && (a.status === 'in_progress' || a.status === 'confirmed')) {
              quickBtns.push(el('button', { type: 'button', class: 'btn btn-small', onclick: async () => { await api.patch(`/api/barber/appointments/${a.id}/status`, { status: 'done' }); await loadDashboard(); } }, 'خلص'));
            }
            if (!a.isBilled && a.status === 'confirmed') {
              quickBtns.push(el('button', { type: 'button', class: 'btn btn-danger btn-small', onclick: async () => { await api.patch(`/api/barber/appointments/${a.id}/status`, { status: 'no_show' }); await loadDashboard(); } }, 'ماحضرش'));
            }
            const waRem = a.status === 'confirmed'
              ? Salon.ui.waButton('واتساب تذكير', 'remind', {
                  salonName: res.salon.name,
                  customerName: a.customerName,
                  barberName: res.barber.name,
                  date: a.date,
                  start: a.start,
                  code: a.code,
                  phone: a.phone,
                })
              : null;
            if (waRem) quickBtns.push(waRem);

            return el('li', { class: `row${a.status === 'cancelled' ? ' is-cancelled' : ''}` },
              el('div', { class: 'row-time' }, time.format12(a.start), el('small', {}, `لحد ${time.format12(a.start + a.duration, { markOvernight: true })}`)),
              el('div', { class: 'row-info' },
                el('p', {}, el('strong', {}, a.customerName), ' ', statusBadge(a.status), a.isBilled && el('span', { class: 'status status-done', style: 'margin-inline-start:6px' }, 'مدفوع')),
                el('p', { class: 'meta' }, `${svcLabel} • ${money(a.pricePiasters)}`),
                el('p', { class: 'meta' }, el('a', { href: `tel:${a.phone}`, dir: 'ltr' }, a.phone), ` • كود ${a.code}`),
                a.notes && el('p', { class: 'meta' }, `ملاحظة: ${a.notes}`)),
              el('div', { class: 'row-action', style: 'flex-wrap:wrap' }, ...quickBtns, statusSelect));
          })
          : [el('li', { class: 'empty' }, `مفيش مواعيد أو طابور يوم ${longDate(selectedDate)}.`)]),
      );

      const dbLike = { barbers: [res.barber], services: res.services };
      const inboxError = el('p', { class: 'error', role: 'alert' });
      const cards = res.requests.map((r) => {
        if (r.status !== 'pending') return Salon.renderRequestCard(dbLike, r);
        const noteInput = el('input', { type: 'text', placeholder: 'رد أو ملاحظة للعميل (اختياري)', maxLength: 200 });
        const answer = async (accept) => {
          inboxError.textContent = '';
          const ans = await api.post(`/api/barber/requests/${r.id}/answer`, { accept, replyNote: noteInput.value });
          if (ans.ok) await loadDashboard();
          else inboxError.textContent = ans.message;
        };
        return Salon.renderRequestCard(dbLike, r,
          el('div', {},
            el('div', { class: 'field', style: 'margin-top:var(--space-3)' }, noteInput),
            el('div', { class: 'actions', style: 'margin-top:var(--space-2)' },
              el('button', { type: 'button', class: 'btn', onclick: () => answer(true) }, 'اقبل'),
              el('button', { type: 'button', class: 'btn btn-danger', onclick: () => answer(false) }, 'ارفض'))));
      });
      $('#inbox').replaceChildren(inboxError, ...(cards.length ? cards : [el('p', { class: 'empty' }, 'مفيش طلبات خاصة لسه.')]));

      // Gallery upload & review status
      const galleryBox = $('#barber-gallery-box');
      if (galleryBox) {
        const photoFile = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
        const photoCap = el('input', { type: 'text', maxLength: 120, placeholder: 'وصف القصة / التسريحة (اختياري)' });
        const photoErr = el('p', { class: 'error', role: 'alert' });
        const photoSaved = el('p', { class: 'saved', role: 'status' });
        const photoBtn = el('button', { type: 'submit', class: 'btn btn-small' }, 'رفع صورة للمعرض');

        const uploadForm = el('form', { class: 'editor', noValidate: true },
          el('div', { class: 'day-name' }, 'إضافة صورة جديدة لمعرض أعمالك (تنشر بعد موافقة المدير)'),
          el('div', { class: 'field' }, el('label', {}, 'اختار صورة', photoFile)),
          el('div', { class: 'field grow' }, el('label', {}, 'وصف مختصر', photoCap)),
          photoBtn,
          photoErr,
          photoSaved);

        uploadForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          photoErr.textContent = '';
          photoSaved.textContent = '';
          if (!photoFile.files?.[0]) {
            photoErr.textContent = 'اختار صورة الأول.';
            return;
          }
          photoBtn.disabled = true;
          try {
            const photoData = await Salon.ui.shrinkImage(photoFile.files[0], 900, 0.8);
            const up = await api.post('/api/barber/photos', {
              barberId: res.barber.id,
              photoData,
              caption: photoCap.value,
            });
            if (!up.ok) { photoErr.textContent = up.message; return; }
            uploadForm.reset();
            photoSaved.textContent = 'تم رفع الصورة وهي مستنية موافقة المدير.';
            await loadDashboard();
          } catch {
            photoErr.textContent = 'تعذر قراءة الصورة، جرب صورة تانية.';
          } finally {
            photoBtn.disabled = false;
          }
        });

        const photoStatusMap = {
          pending: ['status-confirmed', 'مستني موافقة'],
          approved: ['status-done', 'منشور'],
          rejected: ['status-cancelled', 'مرفوض'],
        };
        const photoCards = (res.photos || []).map((p) => {
          const [cls, txt] = photoStatusMap[p.status] || ['status-neutral', p.status];
          return el('div', { class: 'gallery-card' },
            el('img', { src: p.photoPath, alt: p.caption || res.barber.name }),
            el('div', { class: 'gallery-meta' },
              el('span', { class: `status ${cls}` }, txt),
              p.caption && el('span', {}, p.caption),
              p.reviewNote && el('span', {}, `ملاحظة: ${p.reviewNote}`),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-small',
                onclick: async () => {
                  await api.del(`/api/barber/photos/${p.id}`);
                  await loadDashboard();
                },
              }, 'حذف')));
        });

        const ratingSum = res.ratingSummary || { count: 0, average: 0 };
        const revRows = (res.reviews || []).slice(0, 10).map((r) =>
          el('li', { class: 'row' },
            el('div', { class: 'row-time' }, `★ ${r.rating}/5`),
            el('div', { class: 'row-info' },
              el('p', {}, el('strong', {}, r.customerName || 'عميل')),
              r.comment && el('p', { class: 'meta' }, r.comment))));

        galleryBox.replaceChildren(
          uploadForm,
          el('div', { class: 'gallery-grid' }, ...(photoCards.length ? photoCards : [el('p', { class: 'empty' }, 'لسه مرفعتش صور شغلك.')])),
          el('h2', { class: 'section' }, `تقييمات العملاء (${ratingSum.count ? `★ ${ratingSum.average} من ${ratingSum.count}` : 'لا يوجد تقييمات بعد'})`),
          el('ul', { class: 'rows' }, ...(revRows.length ? revRows : [el('li', { class: 'empty' }, 'مفيش تقييمات لسه.')])),
        );
      }
    }

    function renderView() {
      if (!currentUser) {
        authBox.hidden = false;
        appBox.hidden = true;

        const regName = el('input', { type: 'text', maxLength: 40, placeholder: 'الاسم الكامل' });
        const regUser = el('input', { type: 'text', dir: 'ltr', placeholder: 'مثال: ahmed1' });
        const regPhone = el('input', { type: 'tel', dir: 'ltr', placeholder: '01xxxxxxxxx (اختياري)' });
        const regSpec = el('input', { type: 'text', maxLength: 60, placeholder: 'مثال: تدريج ودقن' });
        const regPass = el('input', { type: 'password', dir: 'ltr', placeholder: '6 حروف أو أرقام على الأقل' });
        const regErr = el('p', { class: 'error', role: 'alert' });
        const regSaved = el('p', { class: 'saved', role: 'status' });
        const regBtn = el('button', { type: 'submit', class: 'btn btn-outline', style: 'width:100%' }, 'طلب تسجيل حساب حلاق');

        const regForm = el('form', { class: 'sheet login-sheet', noValidate: true },
          el('h2', {}, 'حلاق جديد؟ سجل حسابك'),
          el('p', { class: 'hint' }, 'حسابك هيفضل "مستني موافقة" لحد ما صاحب الصالون يقبله.'),
          el('div', { class: 'field' }, el('label', {}, 'الاسم', regName)),
          el('div', { class: 'field' }, el('label', {}, 'اسم المستخدم', regUser)),
          el('div', { class: 'field' }, el('label', {}, 'الموبايل (اختياري)', regPhone)),
          el('div', { class: 'field' }, el('label', {}, 'التخصص (اختياري)', regSpec)),
          el('div', { class: 'field' }, el('label', {}, 'كلمة المرور', regPass)),
          regErr,
          regSaved,
          regBtn);

        regForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          regErr.textContent = '';
          regSaved.textContent = '';
          regBtn.disabled = true;
          const res = await api.post('/api/auth/register/barber', {
            displayName: regName.value,
            username: regUser.value,
            phone: regPhone.value,
            specialty: regSpec.value,
            password: regPass.value,
          });
          regBtn.disabled = false;
          if (!res.ok) { regErr.textContent = res.message; return; }
          regForm.reset();
          regSaved.textContent = 'تم استلام طلبك وهو دلوقتي مستني موافقة المدير.';
        });

        authBox.replaceChildren(
          renderLoginCard({
            title: 'دخول الحلاق',
            subtitle: 'سجل دخول بحسابك لمتابعة مواعيدك وطلباتك الخاصة.',
            onSuccess: async (user) => {
              currentUser = user;
              initializedDate = false;
              renderView();
            },
          }),
          regForm,
        );
        return;
      }

      if (currentUser.mustChangePassword) {
        authBox.hidden = false;
        appBox.hidden = true;
        authBox.replaceChildren(
          el('div', { class: 'sheet' },
            el('h2', {}, 'تغيير كلمة المرور المؤقتة'),
            el('p', { class: 'notice notice-warn' }, 'لازم تغير كلمة المرور المؤقتة الأول قبل الشغل.'),
            renderPasswordForm(async () => {
              const me = await api.get('/api/auth/me');
              if (me.ok) currentUser = me.user;
              renderView();
            })),
        );
        return;
      }

      authBox.hidden = true;
      appBox.hidden = false;
      $('#barber-date').value = selectedDate;
      $('#barber-password-box').replaceChildren(renderPasswordForm());
      loadDashboard();
    }

    $('#barber-date').addEventListener('change', (e) => {
      initializedDate = true;
      selectedDate = e.target.value || time.toDateKey(new Date());
      loadDashboard();
    });
    $('#barber-prev').addEventListener('click', () => {
      initializedDate = true;
      selectedDate = time.addDays(selectedDate, -1);
      $('#barber-date').value = selectedDate;
      loadDashboard();
    });
    $('#barber-today').addEventListener('click', () => {
      initializedDate = false;
      loadDashboard();
    });
    $('#barber-next').addEventListener('click', () => {
      initializedDate = true;
      selectedDate = time.addDays(selectedDate, 1);
      $('#barber-date').value = selectedDate;
      loadDashboard();
    });
    $('#barber-select').addEventListener('change', (e) => {
      selectedBarberId = e.target.value;
      loadDashboard();
    });

    const me = await api.get('/api/auth/me');
    if (me.ok) {
      if (!me.setupCompleted) {
        location.replace('/?page=setup');
        return;
      }
      currentUser = me.user;
    }
    renderView();
    api.subscribe(() => {
      if (!currentUser) return;
      const active = document.activeElement;
      if (active && active.closest('#inbox, #barber-password-box')) return;
      loadDashboard();
    });
  };
})(globalThis.Salon);
