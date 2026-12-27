(function (root) {
  const Salon = root.Salon || (root.Salon = {});
  Salon.pages = Salon.pages || {};

  async function request(url, options = {}) {
    try {
      const init = {
        method: options.method || 'GET',
        credentials: 'same-origin',
        headers: { ...options.headers },
      };
      if (options.body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
      const res = await fetch(url, init);
      const offlineBanner = document.getElementById('offline-banner');
      if (offlineBanner && navigator.onLine !== false) offlineBanner.hidden = true;
      const data = await res.json().catch(() => ({ ok: false, message: Salon.validation.MESSAGES.STORAGE }));
      if (!res.ok && data.ok !== false) {
        return { ok: false, error: 'HTTP', message: Salon.validation.MESSAGES.STORAGE };
      }
      return data;
    } catch {
      const offlineBanner = document.getElementById('offline-banner');
      if (offlineBanner) offlineBanner.hidden = false;
      return { ok: false, error: 'NETWORK', message: 'تعذر الاتصال بالسيرفر. تأكد من الإنترنت وحاول تاني.' };
    }
  }

  function subscribe(onSync) {
    if (typeof EventSource === 'undefined') return () => {};
    let timer = null;
    const es = new EventSource('/api/events');
    es.addEventListener('sync', () => {
      clearTimeout(timer);
      timer = setTimeout(onSync, 150);
    });
    return () => {
      clearTimeout(timer);
      es.close();
    };
  }

  Salon.api = {
    get: (url) => request(url),
    post: (url, body) => request(url, { method: 'POST', body }),
    put: (url, body) => request(url, { method: 'PUT', body }),
    patch: (url, body) => request(url, { method: 'PATCH', body }),
    del: (url, body) => request(url, { method: 'DELETE', body }),
    subscribe,
  };
})(globalThis);
