// Only use in a fresh test context. Cookies are scoped by host and path,
// not port. Never ask Playwright for cookies, even with a URL filter.
export function localTestOrigin(base) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base) || new URL(base).origin !== base) {
    throw new Error('Expected an IPv4 loopback test origin with an explicit port');
  }
  return base;
}

// Observe writes even if the cookie is deleted immediately or scoped to a
// path that no page visits. Never pass the setter arguments to the binding.
function observeWrites(origin) {
  if (location.origin !== origin) return;
  const notify = globalThis.__testCookieWrite;
  if (typeof notify !== 'function') throw new Error('Cookie observer missing');
  let clean = true;
  const signal = () => {
    clean = false;
    notify('');
  };
  if (typeof Document !== 'undefined') {
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(Document.prototype, 'cookie', {
      ...cookie,
      set(value) {
        signal();
        return cookie.set.call(this, value);
      },
    });
  }
  if (typeof CookieStore !== 'undefined') {
    const set = CookieStore.prototype.set;
    CookieStore.prototype.set = function (...args) {
      signal();
      return set.apply(this, args);
    };
  }
  Object.defineProperty(globalThis, '__testCookieClean', { get: () => clean });
  return true;
}

export async function watchLocalCookies(base, send) {
  const origin = localTestOrigin(base);
  const urls = new Set([origin + '/']);
  let violation = false;
  const source = `(${observeWrites})(${JSON.stringify(origin)})`;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: '__testCookieWrite' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source });
  await send('Network.enable');
  return {
    // Installation may execute before a worker's JS realm is observable.
    // Check the served script against the local build and the same Cookie
    // Store prohibition as the site audit, before registering the worker.
    async checkWorkerScript(path, expected) {
      if (path !== '/sw.js' && path !== '/app/sw.js') throw new Error('Unexpected worker path');
      const response = await fetch(origin + path, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Service-Worker': 'script' },
      });
      const script = Buffer.from(await response.arrayBuffer());
      const valid = response.status === 200 && !response.headers.has('set-cookie') &&
        script.equals(expected) && !/\b[cC]ookieStore\b/.test(script.toString('utf8'));
      if (!valid) violation = true;
      return valid;
    },
    async watchWorker(workerSend) {
      await workerSend('Runtime.enable');
      await workerSend('Runtime.addBinding', { name: '__testCookieWrite' });
      const result = await workerSend('Runtime.evaluate', { expression: source });
      if (result.result?.value !== true) violation = true;
    },
    onEvent(method, params) {
      if (method === 'Runtime.bindingCalled' && params.name === '__testCookieWrite') violation = true;
      if (method === 'Network.requestWillBeSent') {
        const url = new URL(params.request.url);
        if (url.protocol === 'http:' && url.origin === origin) urls.add(origin + url.pathname);
      }
      // ExtraInfo includes blocked and redirect cookies. Keep only a flag.
      const headers = method === 'Network.responseReceivedExtraInfo' ? params.headers :
        method === 'Network.responseReceived' ? params.response.headers : params.redirectResponse?.headers;
      if (headers && Object.keys(headers).some((k) => k.toLowerCase() === 'set-cookie')) violation = true;
    },
    async clean() {
      // A missed injection or navigation away must never count as a pass.
      const state = await send('Runtime.evaluate', {
        expression: `location.origin === ${JSON.stringify(origin)} && globalThis.__testCookieClean === true`,
      });
      if (state.result?.value !== true) return false;
      // Explicit nonempty URL list in the *page session*, including every
      // observed local request path. This also sees HttpOnly cookies.
      const { cookies } = await send('Network.getCookies', { urls: [...urls] });
      return cookies.length === 0 && !violation;
    },
  };
}
