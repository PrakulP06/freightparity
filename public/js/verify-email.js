/**
 * FreightParity — Email Verification Page Controller
 * Reads `?token=...` from URL and submits to POST /api/auth/verify-email.
 */

import { apiFetch } from './api.js';

const savedTheme = localStorage.getItem('fp.theme');
if (savedTheme && ['light', 'dark', 'navy', 'slate'].includes(savedTheme)) {
  document.documentElement.setAttribute('data-theme', savedTheme);
}

const loader = document.getElementById('verify-status');
const msgEl = document.getElementById('verify-message');

/**
 * @param {string} text
 * @param {'success' | 'error'} kind
 */
function showResult(text, kind) {
  if (loader) loader.classList.add('hidden');
  if (!msgEl) return;
  msgEl.classList.remove('hidden', 'callout-danger', 'callout-success');
  msgEl.classList.add(kind === 'success' ? 'callout-success' : 'callout-danger');
  msgEl.textContent = text;
}

const token = new URLSearchParams(window.location.search).get('token') || '';
if (!token) {
  showResult('This confirmation link is missing its code. Please open the exact link from your email or request a new one in Settings.', 'error');
} else {
  try {
    await apiFetch('/api/auth/verify-email', {
      method: 'POST',
      body: { token },
    });
    showResult('Your email is confirmed! You can now use your account normally.', 'success');
  } catch (err) {
    showResult(err instanceof Error ? err.message : 'This confirmation link is invalid or has expired.', 'error');
  }
}
