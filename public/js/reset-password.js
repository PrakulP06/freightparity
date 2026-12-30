/**
 * FreightParity — Reset Password Page Controller
 * Reads `?token=...` from URL and submits to POST /api/auth/reset-password.
 */

import { apiFetch } from './api.js';

const storedTheme = localStorage.getItem('fp.theme');
if (storedTheme && ['light', 'dark', 'navy', 'slate'].includes(storedTheme)) {
  document.documentElement.setAttribute('data-theme', storedTheme);
}

const form = document.getElementById('reset-form');
const tokenInput = /** @type {HTMLInputElement | null} */ (document.getElementById('reset-token'));
const pwInput = /** @type {HTMLInputElement | null} */ (document.getElementById('reset-password'));
const confirmInput = /** @type {HTMLInputElement | null} */ (document.getElementById('reset-confirm'));
const submitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('reset-submit'));
const feedback = document.getElementById('reset-feedback');

const params = new URLSearchParams(window.location.search);
const urlToken = params.get('token');
if (tokenInput && urlToken) {
  tokenInput.value = urlToken;
}

/**
 * @param {string} msg
 * @param {'success' | 'error'} kind
 */
function showFeedback(msg, kind) {
  if (!feedback) return;
  feedback.classList.remove('hidden', 'callout-danger', 'callout-success');
  feedback.classList.add(kind === 'success' ? 'callout-success' : 'callout-danger');
  feedback.textContent = msg;
}

if (form) {
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const token = tokenInput?.value.trim() || '';
    const newPassword = pwInput?.value || '';
    const confirmPassword = confirmInput?.value || '';

    if (token.length < 16) {
      showFeedback('Please paste the full reset code from your link.', 'error');
      return;
    }
    if (newPassword.length < 8) {
      showFeedback('Your new password must be at least 8 characters.', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      showFeedback('Passwords do not match. Please re-type both fields.', 'error');
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        body: { token, newPassword },
      });
      showFeedback('Your password has been updated. All old sessions were signed out. You can now sign in with your new password.', 'success');
      if (pwInput) pwInput.value = '';
      if (confirmInput) confirmInput.value = '';
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Unable to reset password. The link may be expired.', 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}
