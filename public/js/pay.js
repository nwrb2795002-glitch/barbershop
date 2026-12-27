(function (Salon) {
  const METHODS = { card: 'فيزا / ماستركارد', vodafone_cash: 'فودافون كاش', instapay: 'InstaPay' };

  function box(amountPiasters) {
    const { el, money } = Salon.ui;
    const hints = {
      card: 'البطاقة المحفوظة •••• •••• •••• 4242',
      vodafone_cash: 'المبلغ هيتسحب من محفظة رقم موبايلك',
      instapay: 'التحويل هيتم من حساب InstaPay المربوط برقمك',
    };
    const hint = el('p', { class: 'pay-hint' }, hints.card);
    const options = Object.entries(METHODS).map(([value, label]) =>
      el('label', { class: 'pay-option' },
        el('input', { type: 'radio', name: 'payMethod', value, checked: value === 'card' }),
        el('span', {}, label)));
    const node = el('fieldset', { class: 'pay-box' },
      el('legend', {}, `الدفع: ${money(amountPiasters)}`),
      options,
      hint);
    node.addEventListener('change', (event) => { hint.textContent = hints[event.target.value]; });
    return node;
  }

  const selected = (scope) => scope.querySelector('input[name="payMethod"]:checked')?.value || 'card';

  async function processing(task) {
    const { el } = Salon.ui;
    const overlay = el('dialog', { class: 'pay-overlay' },
      el('i', { class: 'pay-spinner', 'aria-hidden': 'true' }),
      el('p', { role: 'status' }, 'جاري تأكيد الدفع...'));
    overlay.addEventListener('cancel', (event) => event.preventDefault());
    document.body.append(overlay);
    overlay.showModal();
    try {
      const [result] = await Promise.all([task(), new Promise((done) => setTimeout(done, 1600))]);
      if (result.ok) {
        overlay.replaceChildren(el('i', { class: 'pay-done', 'aria-hidden': 'true' }, '✓'), el('p', { role: 'status' }, 'تم الدفع بنجاح'));
        await new Promise((done) => setTimeout(done, 900));
      }
      return result;
    } finally {
      overlay.close();
      overlay.remove();
    }
  }

  Salon.pay = { METHODS, box, selected, processing };
})(globalThis.Salon);
