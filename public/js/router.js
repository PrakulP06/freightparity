/**
 * FreightParity — Hash-Based SPA Router
 * Zero external dependencies. Supports query params and route aliases.
 *
 * @module router
 */

/**
 * @typedef {'dashboard' | 'workbench' | 'onboarding' | 'reports' | 'settings'} RouteName
 */

/**
 * @typedef {Object} ParsedRoute
 * @property {RouteName} name
 * @property {string} raw
 * @property {URLSearchParams} params
 * @property {Record<string, string>} query
 */

/**
 * @typedef {Object} RouterInstance
 * @property {() => ParsedRoute} getCurrent
 * @property {() => void} start
 * @property {() => void} stop
 * @property {(target: RouteName | string, query?: Record<string, string | number | boolean | null | undefined>, options?: { replace?: boolean }) => void} navigate
 */

/** @type {ReadonlyArray<RouteName>} */
const VALID_ROUTES = Object.freeze([
  'dashboard',
  'workbench',
  'onboarding',
  'reports',
  'settings',
]);

/** @type {Readonly<Record<string, RouteName>>} */
const ROUTE_ALIASES = Object.freeze({
  '': 'dashboard',
  home: 'dashboard',
  overview: 'dashboard',
  findings: 'workbench',
  audit: 'workbench',
  import: 'onboarding',
  imports: 'onboarding',
  rates: 'onboarding',
  'rate-cards': 'onboarding',
  packets: 'reports',
  exports: 'reports',
  billing: 'settings',
  license: 'settings',
  workspace: 'settings',
});

/**
 * Parse a location hash string into a normalized {@link ParsedRoute}.
 *
 * @param {string} [hashString=window.location.hash]
 * @returns {ParsedRoute}
 */
export function parseHash(hashString = window.location.hash) {
  const cleaned = String(hashString || '').replace(/^#\/?/, '');
  const qIndex = cleaned.indexOf('?');
  const pathPart = (qIndex >= 0 ? cleaned.slice(0, qIndex) : cleaned)
    .split('/')[0]
    .trim()
    .toLowerCase();
  const queryPart = qIndex >= 0 ? cleaned.slice(qIndex + 1) : '';
  const params = new URLSearchParams(queryPart);

  /** @type {Record<string, string>} */
  const query = {};
  for (const [k, v] of params.entries()) {
    query[k] = v;
  }

  /** @type {RouteName} */
  let name = 'dashboard';
  if (VALID_ROUTES.includes(/** @type {RouteName} */ (pathPart))) {
    name = /** @type {RouteName} */ (pathPart);
  } else if (ROUTE_ALIASES[pathPart]) {
    name = ROUTE_ALIASES[pathPart];
  }

  return {
    name,
    raw: hashString || '#/dashboard',
    params,
    query,
  };
}

/**
 * Build a normalized hash URL from a route name and optional query object.
 *
 * @param {RouteName | string} target
 * @param {Record<string, string | number | boolean | null | undefined>} [query]
 * @returns {string}
 */
function buildHash(target, query) {
  const route = parseHash(String(target));
  const qs = new URLSearchParams();
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        qs.set(k, String(v));
      }
    }
  } else if (String(target).includes('?')) {
    for (const [k, v] of route.params.entries()) {
      qs.set(k, v);
    }
  }
  const suffix = qs.toString();
  return suffix ? `#/${route.name}?${suffix}` : `#/${route.name}`;
}

/**
 * Navigate to a hash route inside the FreightParity app shell.
 *
 * @param {RouteName | string} target
 * @param {Record<string, string | number | boolean | null | undefined>} [query]
 * @param {{ replace?: boolean }} [options={}]
 * @returns {void}
 */
export function navigate(target, query, options = {}) {
  const nextHash = buildHash(target, query);
  if (options.replace) {
    window.history.replaceState(null, '', nextHash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  if (window.location.hash === nextHash) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  window.location.hash = nextHash;
}

/**
 * Create and bind a hash-based router instance.
 *
 * @param {(route: ParsedRoute) => void | Promise<void>} onRouteChange
 * @returns {RouterInstance}
 */
export function createRouter(onRouteChange) {
  /** @type {ParsedRoute} */
  let current = parseHash(window.location.hash);
  let started = false;

  const handleHashChange = () => {
    current = parseHash(window.location.hash);
    void onRouteChange(current);
  };

  return {
    getCurrent() {
      return current;
    },
    start() {
      if (started) return;
      started = true;
      if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
        window.history.replaceState(null, '', '#/dashboard');
      }
      window.addEventListener('hashchange', handleHashChange);
      handleHashChange();
    },
    stop() {
      if (!started) return;
      started = false;
      window.removeEventListener('hashchange', handleHashChange);
    },
    navigate,
  };
}
