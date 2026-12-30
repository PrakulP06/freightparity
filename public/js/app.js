/**
 * FreightParity — App Shell Bootstrap & Centralized Pub/Sub Store
 * Loads view modules dynamically via `./views/{dashboard,workbench,onboarding,reports,settings}.js`
 * and calls `mount(container, ctx)`.
 * Zero external CDNs, zero untrusted innerHTML, strict CSP compatible.
 *
 * @module app
 */

import { apiFetch, ApiError, el, clearEl, createLoader } from './api.js';
import { createRouter, navigate } from './router.js';

/**
 * @typedef {import('./api.js').WorkspaceDTO} WorkspaceDTO
 * @typedef {import('./api.js').AuthUserDTO} AuthUserDTO
 * @typedef {import('./router.js').RouteName} RouteName
 * @typedef {import('./router.js').ParsedRoute} ParsedRoute
 */

/**
 * @typedef {Object} AppState
 * @property {AuthUserDTO | null} user
 * @property {Array<WorkspaceDTO>} workspaces
 * @property {string | null} activeWorkspaceId
 * @property {WorkspaceDTO | null} activeWorkspace
 * @property {Record<string, unknown> | null} meta
 * @property {RouteName} route
 * @property {Record<string, string>} query
 * @property {'light' | 'dark'} theme
 * @property {boolean} loading
 * @property {boolean} auditing
 * @property {number} dataVersion
 */

/**
 * @template T
 * @typedef {Object} Store
 * @property {() => T} getState
 * @property {(patch: Partial<T> | ((prev: T) => Partial<T>)) => void} setState
 * @property {(listener: (state: T, prev: T) => void) => () => void} subscribe
 */

/**
 * @typedef {Object} ModalConfig
 * @property {string} title
 * @property {Node | string} content
 * @property {Array<{ label: string, className?: string, onClick?: () => void | boolean | Promise<void | boolean> }>} [actions]
 * @property {'md' | 'lg'} [size='md']
 */

/**
 * @typedef {Object} DrawerConfig
 * @property {string} title
 * @property {string} [subtitle]
 * @property {Node | string} content
 * @property {Array<{ label: string, className?: string, onClick?: () => void | boolean | Promise<void | boolean> }>} [actions]
 */

/**
 * @typedef {Object} ViewContext
 * @property {Store<AppState>} store
 * @property {WorkspaceDTO | null} workspace
 * @property {string | null} workspaceId
 * @property {ParsedRoute} route
 * @property {(target: RouteName | string, query?: Record<string, string | number | boolean | null | undefined>, options?: { replace?: boolean }) => void} navigate
 * @property {(message: string, type?: 'info' | 'success' | 'warning' | 'error', durationMs?: number) => void} toast
 * @property {(config: ModalConfig) => void} openModal
 * @property {() => void} closeModal
 * @property {(config: DrawerConfig) => void} openDrawer
 * @property {() => void} closeDrawer
 * @property {(opts: { title: string, message: string, confirmLabel?: string, danger?: boolean }) => Promise<boolean>} confirmDialog
 * @property {() => Promise<Array<WorkspaceDTO>>} refreshWorkspaces
 * @property {() => Promise<void>} runAudit
 * @property {(workspaceId: string) => void} selectWorkspace
 * @property {() => void} notifyDataChanged
 */

const THEME_KEY = 'fp.theme';
const ACTIVE_WS_KEY = 'fp.activeWorkspaceId';

/** @type {Readonly<Record<RouteName, string>>} */
const VIEW_MODULES = Object.freeze({
  dashboard: './views/dashboard.js',
  workbench: './views/workbench.js',
  onboarding: './views/onboarding.js',
  reports: './views/reports.js',
  settings: './views/settings.js',
});

/** @type {ReadonlyArray<RouteName>} */
const SHORTCUT_ROUTES = Object.freeze([
  'dashboard',
  'workbench',
  'onboarding',
  'reports',
  'settings',
]);

/**
 * Create a lightweight centralized pub/sub store.
 *
 * @template {Record<string, any>} T
 * @param {T} initialState
 * @returns {Store<T>}
 */
export function createStore(initialState) {
  /** @type {T} */
  let state = { ...initialState };
  /** @type {Set<(next: T, prev: T) => void>} */
  const listeners = new Set();

  return {
    getState() {
      return state;
    },
    setState(patch) {
      const prev = state;
      const partial = typeof patch === 'function' ? patch(prev) : patch;
      if (!partial || typeof partial !== 'object') return;
      state = { ...prev, ...partial };
      for (const listener of listeners) {
        try {
          listener(state, prev);
        } catch (err) {
          console.error('[FreightParity store subscriber error]', err);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Resolve initial theme from localStorage (`fp.theme`).
 * @returns {'light' | 'dark'}
 */
const THEME_ORDER = ['light', 'dark', 'navy', 'slate'];
const THEME_LABELS = { light: 'Light', dark: 'Dark', navy: 'Navy', slate: 'Slate' };

function getInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved && THEME_ORDER.includes(saved)) return saved;
    if (saved === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // ignore
  }
  return 'light';
}

/**
 * Apply theme to document and persist in `fp.theme`.
 * @param {string} theme
 */
function applyTheme(theme) {
  const safe = THEME_ORDER.includes(theme) ? theme : 'light';
  document.documentElement.setAttribute('data-theme', safe);
  try {
    localStorage.setItem(THEME_KEY, safe);
  } catch {
    // ignore
  }
  const btn = document.getElementById('btn-theme-toggle');
  if (btn) {
    btn.textContent = `Theme: ${THEME_LABELS[safe]}`;
    btn.setAttribute('aria-label', `Theme: ${THEME_LABELS[safe]}. Click to cycle themes.`);
    btn.setAttribute('aria-pressed', String(safe === 'dark'));
  }
}

/** @type {Store<AppState>} */
export const store = createStore({
  user: null,
  workspaces: [],
  activeWorkspaceId: null,
  activeWorkspace: null,
  meta: null,
  route: 'dashboard',
  query: {},
  theme: getInitialTheme(),
  loading: true,
  auditing: false,
  dataVersion: 0,
});

/** @type {(() => void) | null} */
let activeUnmount = null;
/** @type {number} */
let mountToken = 0;

/**
 * Display an accessible toast notification in `#toast-root`.
 *
 * @param {string} message
 * @param {'info' | 'success' | 'warning' | 'error'} [type='info']
 * @param {number} [durationMs=4200]
 */
function toast(message, type = 'info', durationMs = 4200) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const variantClass = type === 'error' ? ' is-error' : (type === 'warning' ? ' is-warning' : '');
  const node = el('div', {
    class: `toast${variantClass}`,
    role: type === 'error' ? 'alert' : 'status',
  },
    el('span', { text: message }),
    el('button', {
      type: 'button',
      class: 'toast-close',
      'aria-label': 'Dismiss notification',
      text: '×',
      onClick: () => node.remove(),
    }),
  );

  root.appendChild(node);
  if (durationMs > 0) {
    window.setTimeout(() => node.remove(), durationMs);
  }
}

/**
 * Close modal overlay.
 */
function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.classList.add('hidden');
  clearEl(root);
}

/**
 * Open modal dialog inside `#modal-root`.
 * @param {ModalConfig} config
 */
function openModal(config) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  clearEl(root);

  const actions = Array.isArray(config.actions) && config.actions.length > 0
    ? config.actions
    : [{ label: 'Close', className: 'btn btn-secondary' }];

  const footer = el('div', { class: 'modal-footer' },
    actions.map((act) =>
      el('button', {
        type: 'button',
        class: act.className || 'btn btn-secondary',
        text: act.label,
        onClick: async () => {
          if (act.onClick) {
            const keepOpen = await act.onClick();
            if (keepOpen === false) return;
          }
          closeModal();
        },
      })
    )
  );

  const dialog = el('div', { class: `modal-dialog${config.size === 'lg' ? ' modal-lg' : ''}` },
    el('div', { class: 'modal-header' },
      el('h2', { id: 'modal-root-title', class: 'modal-title', text: config.title }),
      el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-icon',
        'aria-label': 'Close modal',
        text: '×',
        onClick: closeModal,
      }),
    ),
    el('div', { class: 'modal-body' }, config.content),
    footer,
  );

  root.appendChild(dialog);
  root.classList.remove('hidden');
  const focusable = dialog.querySelector('input, select, textarea, button');
  if (focusable instanceof HTMLElement) focusable.focus();
}

/**
 * Close slide-over drawer overlay.
 */
function closeDrawer() {
  const root = document.getElementById('drawer-root');
  if (!root) return;
  root.classList.add('hidden');
  clearEl(root);
}

/**
 * Open slide-over drawer inside `#drawer-root`.
 * @param {DrawerConfig} config
 */
function openDrawer(config) {
  const root = document.getElementById('drawer-root');
  if (!root) return;
  clearEl(root);

  const headerText = el('div', null,
    el('h2', { id: 'drawer-root-title', class: 'modal-title', text: config.title }),
    config.subtitle ? el('p', { class: 'text-xs text-muted mt-1', text: config.subtitle }) : null,
  );

  const footer = Array.isArray(config.actions) && config.actions.length > 0
    ? el('div', { class: 'drawer-footer' },
        config.actions.map((act) =>
          el('button', {
            type: 'button',
            class: act.className || 'btn btn-secondary',
            text: act.label,
            onClick: async () => {
              if (act.onClick) {
                const keepOpen = await act.onClick();
                if (keepOpen === false) return;
              }
              closeDrawer();
            },
          })
        )
      )
    : null;

  const panel = el('div', { class: 'drawer-panel' },
    el('div', { class: 'drawer-header' },
      headerText,
      el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-icon',
        'aria-label': 'Close drawer',
        text: '×',
        onClick: closeDrawer,
      }),
    ),
    el('div', { class: 'drawer-body' }, config.content),
    footer,
  );

  root.appendChild(panel);
  root.classList.remove('hidden');
}

/**
 * Show a confirmation modal returning a Promise<boolean>.
 * @param {{ title: string, message: string, confirmLabel?: string, danger?: boolean }} opts
 * @returns {Promise<boolean>}
 */
function confirmDialog(opts) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    openModal({
      title: opts.title,
      content: el('p', { class: 'text-secondary', text: opts.message }),
      actions: [
        {
          label: 'Cancel',
          className: 'btn btn-secondary',
          onClick: () => finish(false),
        },
        {
          label: opts.confirmLabel || 'Confirm',
          className: opts.danger ? 'btn btn-danger' : 'btn btn-primary',
          onClick: () => finish(true),
        },
      ],
    });
  });
}

/**
 * Synchronize chrome UI (sidebar active link, workspace switcher, demo banner, Run Audit CTA, user info).
 * @param {AppState} state
 */
function syncChrome(state) {
  document.querySelectorAll('.sidebar-nav .nav-item').forEach((link) => {
    const isActive = link.getAttribute('data-route') === state.route;
    link.classList.toggle('is-active', isActive);
    if (isActive) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });

  const switcher = /** @type {HTMLSelectElement | null} */ (document.getElementById('workspace-switcher'));
  if (switcher) {
    clearEl(switcher);
    if (state.workspaces.length === 0) {
      switcher.appendChild(el('option', { value: '', text: 'No workspaces' }));
      switcher.disabled = true;
    } else {
      switcher.disabled = false;
      for (const ws of state.workspaces) {
        const label = ws.isDemo && !/demo/i.test(String(ws.name || '')) ? `${ws.name} (Demo)` : ws.name;
        switcher.appendChild(
          el('option', {
            value: ws.id,
            text: label,
            selected: ws.id === state.activeWorkspaceId,
          })
        );
      }
    }
  }

  const demoBanner = document.getElementById('demo-banner');
  if (demoBanner) {
    demoBanner.classList.toggle('hidden', !state.activeWorkspace?.isDemo);
  }

  const runAuditBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-run-audit'));
  if (runAuditBtn) {
    runAuditBtn.disabled = !state.activeWorkspaceId || state.auditing;
    runAuditBtn.textContent = state.auditing ? 'Running Audit…' : 'Run Audit';
  }

  const userEl = document.getElementById('sidebar-user-email');
  const logoutBtn = document.getElementById('btn-logout');
  if (userEl) {
    userEl.textContent = state.user?.email || 'Demo Session';
  }
  if (logoutBtn) {
    logoutBtn.classList.toggle('hidden', !state.user);
  }
}

/**
 * Fetch workspaces from `/api/workspaces` and ensure an active workspace is selected.
 * @returns {Promise<Array<WorkspaceDTO>>}
 */
async function refreshWorkspaces() {
  const res = await apiFetch('/api/workspaces');
  const list = Array.isArray(res) ? res : (Array.isArray(res?.workspaces) ? res.workspaces : []);
  let preferred = store.getState().activeWorkspaceId;
  if (!preferred) {
    try {
      preferred = sessionStorage.getItem(ACTIVE_WS_KEY);
    } catch {
      preferred = null;
    }
  }
  const active = list.find((w) => w.id === preferred) || list[0] || null;
  if (active) {
    try {
      sessionStorage.setItem(ACTIVE_WS_KEY, active.id);
    } catch {
      // ignore
    }
  }
  store.setState({
    workspaces: list,
    activeWorkspaceId: active ? active.id : null,
    activeWorkspace: active,
  });
  return list;
}

/**
 * Change active workspace and remount current view.
 * @param {string} workspaceId
 */
function selectWorkspace(workspaceId) {
  const list = store.getState().workspaces;
  const ws = list.find((w) => w.id === workspaceId) || null;
  if (!ws) return;
  try {
    sessionStorage.setItem(ACTIVE_WS_KEY, ws.id);
  } catch {
    // ignore
  }
  store.setState({
    activeWorkspaceId: ws.id,
    activeWorkspace: ws,
    dataVersion: store.getState().dataVersion + 1,
  });
  void mountRoute(router.getCurrent());
}

/**
 * Trigger audit run for the active workspace.
 */
async function runAudit() {
  const wsId = store.getState().activeWorkspaceId;
  if (!wsId) {
    toast('Select or start a workspace first.', 'warning');
    return;
  }
  store.setState({ auditing: true });
  try {
    const result = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/audit/run`, {
      method: 'POST',
      body: {},
    });
    const findingsCount = result?.findingsCount ?? result?.summary?.findingsCount;
    toast(
      findingsCount !== undefined
        ? `Audit complete — ${findingsCount} finding(s) evaluated.`
        : 'Audit run completed successfully.',
      'success'
    );
    store.setState({ dataVersion: store.getState().dataVersion + 1 });
  await mountRoute(router.getCurrent());
  } catch (err) {
    toast(err instanceof ApiError ? err.message : 'Audit run failed.', 'error');
  } finally {
    store.setState({ auditing: false });
  }
}

/**
 * Reset active demo workspace via `POST /api/workspaces/:id/reset-demo`.
 */
async function resetDemoWorkspace() {
  const ws = store.getState().activeWorkspace;
  if (!ws || !ws.isDemo) return;
  const ok = await confirmDialog({
    title: 'Reset Demo Workspace?',
    message: 'This restores the sample invoices, rate cards, and findings back to their initial illustrative state.',
    confirmLabel: 'Reset Demo Data',
    danger: true,
  });
  if (!ok) return;

  try {
    await apiFetch(`/api/workspaces/${encodeURIComponent(ws.id)}/reset-demo`, {
      method: 'POST',
      body: {},
    });
    toast('Demo workspace restored to sample defaults.', 'success');
    await refreshWorkspaces();
    store.setState({ dataVersion: store.getState().dataVersion + 1 });
  await mountRoute(router.getCurrent());
  } catch (err) {
    toast(err instanceof ApiError ? err.message : 'Failed to reset demo workspace.', 'error');
  }
}

/**
 * Build the ViewContext passed to each dynamically loaded view's `mount(container, ctx)`.
 * @param {ParsedRoute} route
 * @returns {ViewContext}
 */
function buildContext(route) {
  const state = store.getState();
  return {
    store,
    workspace: state.activeWorkspace,
    workspaceId: state.activeWorkspaceId,
    getWorkspace: () => store.getState().activeWorkspace,
    getWorkspaceId: () => store.getState().activeWorkspaceId,
    refreshDashboard: () => {
      store.setState({ dataVersion: store.getState().dataVersion + 1 });
    },
    route,
    navigate,
    toast,
    openModal,
    closeModal,
    openDrawer,
    closeDrawer,
    confirmDialog,
    refreshWorkspaces,
    runAudit,
    selectWorkspace,
    notifyDataChanged() {
      store.setState({ dataVersion: store.getState().dataVersion + 1 });
    },
  };
}

/**
 * Render an empty workspace onboarding prompt when no workspaces exist yet.
 * @param {HTMLElement} container
 */
function renderNoWorkspaceState(container) {
  clearEl(container);
  const startBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-lg',
    text: 'Launch Interactive Demo Workspace',
    onClick: async () => {
      startBtn.disabled = true;
      startBtn.textContent = 'Starting Demo…';
      try {
        const res = await apiFetch('/api/demo/start', { method: 'POST', body: {} });
        const wsId = res?.workspace?.id || res?.workspaceId;
        if (wsId) {
          try {
            sessionStorage.setItem(ACTIVE_WS_KEY, String(wsId));
          } catch {
            // ignore
          }
        }
        await refreshWorkspaces();
  await mountRoute(router.getCurrent());
      } catch (err) {
        toast(err instanceof ApiError ? err.message : 'Failed to launch demo workspace.', 'error');
        startBtn.disabled = false;
        startBtn.textContent = 'Launch Interactive Demo Workspace';
      }
    },
  });

  container.appendChild(
    el('div', { class: 'card empty-state' },
      el('h3', { text: 'No FreightParity workspace loaded yet' }),
      el('p', {
        class: 'text-sm text-muted',
        text: 'Launch the sample demo dataset to explore all 14 audit rules immediately, or return to the landing page to sign in.',
      }),
      el('div', { class: 'flex gap-3 flex-wrap justify-center mt-2' },
        startBtn,
        el('a', { href: '/', class: 'btn btn-secondary btn-lg', text: 'Back to Landing Page' }),
      ),
    )
  );
}

/**
 * Dynamically import and mount the route view module into `#main-content`.
 * @param {ParsedRoute} route
 */
async function mountRoute(route) {
  const container = document.getElementById('main-content');
  if (!container) return;

  const token = ++mountToken;
  store.setState({ route: route.name, query: route.query });

  // Close mobile sidebar after navigation
  document.getElementById('app-sidebar')?.classList.remove('is-open');
  document.getElementById('btn-mobile-menu')?.setAttribute('aria-expanded', 'false');

  if (activeUnmount) {
    try {
      activeUnmount();
    } catch {
      // ignore unmount error
    }
    activeUnmount = null;
  }

  if (!store.getState().activeWorkspaceId && route.name !== 'settings') {
    renderNoWorkspaceState(container);
    return;
  }

  clearEl(container);
  container.appendChild(
    el('div', { class: 'card' }, createLoader(`Loading ${route.name}…`))
  );

  const modulePath = VIEW_MODULES[route.name] || VIEW_MODULES.dashboard;
  try {
    const mod = await import(modulePath);
    if (token !== mountToken) return;
    if (typeof mod?.mount !== 'function') {
      throw new Error(`View module ${modulePath} does not export mount(container, ctx).`);
    }
    clearEl(container);
    const cleanup = await mod.mount(container, buildContext(route));
    if (token === mountToken && typeof cleanup === 'function') {
      activeUnmount = cleanup;
    }
  } catch (err) {
    if (token !== mountToken) return;
    clearEl(container);
    container.appendChild(
      el('div', { class: 'card flex-col gap-3' },
        el('h2', { class: 'card-title text-critical', text: `Unable to load "${route.name}" view` }),
        el('p', { class: 'text-sm text-secondary', text: err instanceof Error ? err.message : 'Unexpected module error.' }),
        el('div', { class: 'flex gap-2' },
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Retry',
            onClick: () => void mountRoute(route),
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            text: 'Go to Dashboard',
            onClick: () => navigate('dashboard'),
          }),
        ),
      )
    );
  }
}

/** @type {import('./router.js').RouterInstance} */
const router = createRouter((route) => {
  if (!store.getState().loading) {
    void mountRoute(route);
  }
});

/**
 * Bind global shell interactions & keyboard shortcuts (`Alt+1..5`, `Escape`).
 */
function bindShellEvents() {
  document.getElementById('workspace-switcher')?.addEventListener('change', (e) => {
    const select = /** @type {HTMLSelectElement} */ (e.currentTarget);
    if (select.value) selectWorkspace(select.value);
  });

  document.getElementById('btn-run-audit')?.addEventListener('click', () => {
    void runAudit();
  });

  document.getElementById('btn-reset-demo')?.addEventListener('click', () => {
    void resetDemoWorkspace();
  });

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const cur = THEME_ORDER.indexOf(store.getState().theme);
    const next = THEME_ORDER[(cur + 1) % THEME_ORDER.length];
    applyTheme(next);
    store.setState({ theme: next });
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: {} });
    } catch {
      // redirect regardless
    }
    try {
      sessionStorage.removeItem(ACTIVE_WS_KEY);
    } catch {
      // ignore
    }
    window.location.href = '/';
  });

  const sidebar = document.getElementById('app-sidebar');
  const mobileBtn = document.getElementById('btn-mobile-menu');
  const closeSidebarBtn = document.getElementById('btn-close-sidebar');

  mobileBtn?.addEventListener('click', () => {
    const open = sidebar?.classList.toggle('is-open') ?? false;
    mobileBtn.setAttribute('aria-expanded', String(open));
  });
  closeSidebarBtn?.addEventListener('click', () => {
    sidebar?.classList.remove('is-open');
    mobileBtn?.setAttribute('aria-expanded', 'false');
  });

  document.getElementById('modal-root')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.getElementById('drawer-root')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeDrawer();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!document.getElementById('modal-root')?.classList.contains('hidden')) {
        closeModal();
        return;
      }
      if (!document.getElementById('drawer-root')?.classList.contains('hidden')) {
        closeDrawer();
        return;
      }
      sidebar?.classList.remove('is-open');
      mobileBtn?.setAttribute('aria-expanded', 'false');
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < SHORTCUT_ROUTES.length) {
        e.preventDefault();
        navigate(SHORTCUT_ROUTES[idx]);
      }
    }
  });
}

/**
 * Bootstrap FreightParity app shell.
 */
async function boot() {
  applyTheme(store.getState().theme);

  const splash = document.getElementById('fp-splash');
  if (splash) {
    if (sessionStorage.getItem('fp.appSplashSeen') === '1') {
      splash.remove();
    } else {
      sessionStorage.setItem('fp.appSplashSeen', '1');
      const done = () => splash.remove();
      splash.addEventListener('animationend', (e) => {
        if (e.target === splash && e.animationName === 'fp-splash-hold-dissolve') done();
      });
      setTimeout(done, 1950);
    }
  }
  store.subscribe(syncChrome);
  store.subscribe((s) => {
    const existing = document.getElementById('fp-verify-banner');
    const shouldShow = Boolean(s.user && !s.user.isDemoUser && !s.user.emailVerified);
    if (!shouldShow) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const main = document.getElementById('main-content');
    if (!main || !main.parentElement) return;
    const banner = el('div', { id: 'fp-verify-banner', class: 'verify-banner', role: 'status' },
      el('span', { text: `Please confirm your email (${s.user.email}) to unlock password resets and alerts.` }),
      el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-sm',
        text: 'Resend link',
        onClick: async () => {
          try {
            await apiFetch('/api/auth/resend-verification', { method: 'POST', body: {} });
            toast('Confirmation link sent!', 'success');
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not send link.', 'error');
          }
        },
      }),
    );
    main.parentElement.insertBefore(banner, main);
  });
  bindShellEvents();

  // Start router early to normalize hash
  router.start();

  try {
    const [meRes, metaRes] = await Promise.allSettled([
      apiFetch('/api/auth/me'),
      apiFetch('/api/meta'),
    ]);

    /** @type {AuthUserDTO | null} */
    let user = null;
    if (meRes.status === 'fulfilled' && meRes.value) {
      user = meRes.value.user || (meRes.value.email ? meRes.value : null);
    }

    store.setState({
      user,
      meta: metaRes.status === 'fulfilled' ? metaRes.value : null,
    });

    try {
      await refreshWorkspaces();
    } catch {
      store.setState({ workspaces: [], activeWorkspaceId: null, activeWorkspace: null });
    }
  } finally {
    store.setState({ loading: false });
  }

  // If a real user arrived from a paid plan button (including after Google OAuth redirect),
  // route them straight to the Billing paywall instead of dropping them on the Dashboard.
  const currentUser = store.getState().user;
  let pendingPlan = '';
  try {
    pendingPlan = localStorage.getItem('fp.selectedPlan') || '';
  } catch {
    pendingPlan = '';
  }
  const userTier = String(currentUser?.tierId || currentUser?.tier || 'free_preview');
  const isPaid = userTier !== 'free_preview' && userTier !== 'free';
  if (currentUser && !currentUser.isDemoUser && pendingPlan) {
    if (isPaid) {
      try { localStorage.removeItem('fp.selectedPlan'); } catch { /* ignore */ }
    } else if (router.getCurrent().name === 'dashboard') {
      navigate('settings', { tab: 'billing', plan: pendingPlan }, { replace: true });
      await mountRoute(router.getCurrent());
      return;
    }
  }

  await mountRoute(router.getCurrent());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void boot());
} else {
  void boot();
}
