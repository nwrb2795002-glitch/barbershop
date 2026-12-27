(async function (Salon) {
  function setupConnectivityBanner() {
    let banner = document.getElementById('offline-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'offline-banner';
      banner.className = 'offline-banner';
      banner.setAttribute('role', 'alert');
      banner.textContent = 'انقطع الاتصال بالإنترنت — تأكد من الشبكة قبل تسجيل أي عملية مالية.';
      banner.hidden = navigator.onLine !== false;
      document.body.prepend(banner);
    }
    const syncStatus = () => {
      banner.hidden = navigator.onLine !== false;
    };
    window.addEventListener('online', syncStatus);
    window.addEventListener('offline', syncStatus);
  }

  function registerPwa() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  const wanted = new URLSearchParams(location.search).get('page');
  let page = document.getElementById(`page-${wanted}`) ? wanted : 'home';

  const status = await Salon.api.get('/api/setup/status');
  if (status.ok) {
    if (!status.setupCompleted && page !== 'setup') {
      location.replace('/?page=setup');
      return;
    }
    if (status.setupCompleted && page === 'setup') {
      location.replace('/');
      return;
    }
  }

  const template = document.getElementById(`page-${page}`);
  document.title = template.dataset.title;
  document.body.className = template.dataset.class || '';
  document.body.prepend(template.content.cloneNode(true));
  setupConnectivityBanner();
  registerPwa();
  Salon.page = page;
  Salon.ui.setupThemeToggle();
  if (typeof Salon.pages[page] === 'function') {
    Salon.pages[page]();
  }
})(globalThis.Salon);
