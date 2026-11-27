/**
 * auth-ui.js — Shared Authentication & Progress UI for JorgeAjedrez
 * Supports:
 *   1. Username + Password login/register via /api/users/login and /api/users/register
 *   2. Google Identity Services when GOOGLE_CLIENT_ID is configured
 *   3. Persistent user profile & ELO in localStorage
 */
(function (global) {
  'use strict';

  const CLIENT_ID = (typeof global.GOOGLE_CLIENT_ID === 'string' && global.GOOGLE_CLIENT_ID !== 'GOOGLE_CLIENT_ID')
    ? global.GOOGLE_CLIENT_ID
    : '';

  function decodeJwtPayload(token) {
    try {
      const base64Url = token.split('.')[1];
      const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      const jsonPayload = decodeURIComponent(atob(base64).split('').map(c =>
        '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)
      ).join(''));
      return JSON.parse(jsonPayload);
    } catch {
      return null;
    }
  }

  function getSavedUser() {
    try {
      const raw = localStorage.getItem('chess_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveUser(user, token) {
    localStorage.setItem('chess_user', JSON.stringify(user));
    if (token) localStorage.setItem('chess_token', token);
    renderAuthNavbar();
    global.dispatchEvent(new CustomEvent('chess:auth-changed', { detail: user }));
  }

  function logoutUser() {
    localStorage.removeItem('chess_token');
    localStorage.removeItem('chess_user');
    renderAuthNavbar();
    global.dispatchEvent(new CustomEvent('chess:auth-changed', { detail: null }));
  }

  async function handleGoogleCredential(response) {
    if (!response || !response.credential) return;
    const payload = decodeJwtPayload(response.credential);
    let user = {
      id: payload?.sub || 'google',
      username: payload?.name || 'Jugador',
      name: payload?.name || 'Jugador',
      email: payload?.email || '',
      picture: payload?.picture || '',
      elo: 1200
    };

    try {
      const res = await fetch('/api/users/google-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: response.credential })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          user = { ...user, ...data.user, name: data.user.username || user.name };
        }
      }
    } catch {
      // Fallback to local JWT payload
    }

    saveUser(user, response.credential);
    closeAuthModal();
  }

  function ensureModal() {
    if (document.getElementById('ja-auth-modal')) return;

    const style = document.createElement('style');
    style.textContent = `
      #ja-auth-modal[hidden] { display: none !important; }
      #ja-auth-modal {
        position: fixed; inset: 0; z-index: 4000;
        background: rgba(0, 0, 0, 0.78);
        display: flex; align-items: center; justify-content: center; padding: 16px;
      }
      .ja-auth-card {
        background: #262421; border: 1px solid #4B4847; border-radius: 12px;
        width: min(420px, 100%); padding: 24px; color: #fff;
        box-shadow: 0 20px 56px rgba(0,0,0,0.65);
        font-family: 'Segoe UI', system-ui, sans-serif;
      }
      .ja-auth-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
      .ja-auth-head h2 { margin: 0; font-size: 1.25rem; font-weight: 800; }
      .ja-auth-close {
        background: transparent; border: 1px solid #555; color: #bbb;
        border-radius: 6px; padding: 4px 10px; cursor: pointer; font-weight: 700;
      }
      .ja-auth-tabs { display: flex; gap: 6px; margin-bottom: 14px; }
      .ja-auth-tab {
        flex: 1; padding: 8px; border-radius: 6px; border: 1px solid #4B4847;
        background: #1d1b19; color: #bbb; font-weight: 700; cursor: pointer;
      }
      .ja-auth-tab.active { background: #1f96db; color: #fff; border-color: #1f96db; }
      .ja-auth-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 12px; }
      .ja-auth-field label { font-size: 0.82rem; color: #bbb; font-weight: 600; }
      .ja-auth-field input {
        background: #1a1816; border: 1px solid #4B4847; border-radius: 6px;
        padding: 10px 12px; color: #fff; font-size: 0.95rem;
      }
      .ja-auth-submit {
        width: 100%; background: #81B64C; color: #fff; border: none; border-radius: 8px;
        padding: 11px; font-size: 0.95rem; font-weight: 800; cursor: pointer;
        box-shadow: 0 3px 0 #5d8a32; margin-top: 4px;
      }
      .ja-auth-submit:hover { background: #93c75e; }
      .ja-auth-err { color: #ff6b6b; font-size: 0.84rem; min-height: 20px; margin-top: 8px; }
      .ja-auth-divider {
        display: flex; align-items: center; gap: 10px; margin: 16px 0;
        color: #888; font-size: 0.8rem;
      }
      .ja-auth-divider::before, .ja-auth-divider::after {
        content: ''; flex: 1; height: 1px; background: #3d3d3d;
      }
      .ja-google-box { text-align: center; font-size: 0.82rem; color: #aaa; }
    `;
    document.head.appendChild(style);

    const modal = document.createElement('div');
    modal.id = 'ja-auth-modal';
    modal.hidden = true;
    modal.innerHTML = `
      <div class="ja-auth-card" role="dialog" aria-modal="true" aria-labelledby="ja-auth-title">
        <div class="ja-auth-head">
          <h2 id="ja-auth-title">♟️ Guardar tu progreso</h2>
          <button type="button" class="ja-auth-close" id="ja-auth-close-btn">✕</button>
        </div>
        <div class="ja-auth-tabs">
          <button type="button" class="ja-auth-tab active" data-tab="login">Entrar</button>
          <button type="button" class="ja-auth-tab" data-tab="register">Crear cuenta</button>
        </div>
        <form id="ja-auth-form">
          <div class="ja-auth-field">
            <label for="ja-auth-user">Nombre de usuario</label>
            <input id="ja-auth-user" type="text" required minlength="3" placeholder="Ej: JorgeGM" autocomplete="username" />
          </div>
          <div class="ja-auth-field" id="ja-email-wrap" hidden>
            <label for="ja-auth-email">Email (opcional)</label>
            <input id="ja-auth-email" type="email" placeholder="tu@email.com" autocomplete="email" />
          </div>
          <div class="ja-auth-field">
            <label for="ja-auth-pass">Contraseña</label>
            <input id="ja-auth-pass" type="password" required minlength="4" placeholder="••••••••" autocomplete="current-password" />
          </div>
          <button type="submit" class="ja-auth-submit" id="ja-auth-submit-btn">Entrar</button>
          <div class="ja-auth-err" id="ja-auth-err"></div>
        </form>
        <div class="ja-auth-divider">o con Google</div>
        <div class="ja-google-box" id="ja-google-box"></div>
      </div>
    `;
    document.body.appendChild(modal);

    let mode = 'login';
    const tabs = modal.querySelectorAll('.ja-auth-tab');
    const emailWrap = document.getElementById('ja-email-wrap');
    const submitBtn = document.getElementById('ja-auth-submit-btn');
    const errEl = document.getElementById('ja-auth-err');

    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        mode = tab.dataset.tab;
        emailWrap.hidden = (mode !== 'register');
        submitBtn.textContent = mode === 'register' ? 'Crear cuenta gratis' : 'Entrar';
        errEl.textContent = '';
      });
    });

    document.getElementById('ja-auth-close-btn').onclick = closeAuthModal;
    modal.addEventListener('click', e => { if (e.target === modal) closeAuthModal(); });

    document.getElementById('ja-auth-form').addEventListener('submit', async e => {
      e.preventDefault();
      errEl.textContent = '';
      const username = document.getElementById('ja-auth-user').value.trim();
      const password = document.getElementById('ja-auth-pass').value;
      const email = document.getElementById('ja-auth-email').value.trim() || `${username.toLowerCase()}@jorgeajedrez.local`;

      submitBtn.disabled = true;
      try {
        const endpoint = mode === 'register' ? '/api/users/register' : '/api/users/login';
        const payload = mode === 'register' ? { username, email, password } : { username, password };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) {
          errEl.textContent = data.detail || 'Error al iniciar sesión.';
          return;
        }
        const u = data.user || { username, elo: 1200 };
        saveUser({ ...u, name: u.username || username }, data.session_token || 'local-session');
        closeAuthModal();
      } catch {
        // Offline fallback so progress still saves locally
        saveUser({ id: 'local-' + username, username, name: username, elo: 1200 }, 'local-session');
        closeAuthModal();
      } finally {
        submitBtn.disabled = false;
      }
    });

    const googleBox = document.getElementById('ja-google-box');
    if (CLIENT_ID && global.google?.accounts?.id) {
      global.google.accounts.id.initialize({ client_id: CLIENT_ID, callback: handleGoogleCredential });
      global.google.accounts.id.renderButton(googleBox, { theme: 'filled_black', size: 'large', width: 320 });
    } else {
      googleBox.innerHTML = '<span>Google OAuth requiere configurar <code>GOOGLE_CLIENT_ID</code>. Usa tu cuenta de JorgeAjedrez arriba para guardar tu ELO y progreso ahora mismo.</span>';
    }
  }

  function openAuthModal() {
    ensureModal();
    document.getElementById('ja-auth-modal').hidden = false;
  }

  function closeAuthModal() {
    const m = document.getElementById('ja-auth-modal');
    if (m) m.hidden = true;
  }

  function renderAuthNavbar() {
    const c = document.getElementById('google-auth-container');
    if (!c) return;
    const user = getSavedUser();
    const token = localStorage.getItem('chess_token');
    if (token && user) {
      const displayName = user.name || user.username || 'Jugador';
      const elo = user.elo ? ` · ${user.elo}` : '';
      c.innerHTML = `
        <div class="user-chip">
          ${user.picture ? `<img src="${user.picture}" alt="${displayName}" />` : '<span>👤</span>'}
          <span>${displayName}${elo}</span>
        </div>
        <button class="btn-logout" type="button" onclick="window.logoutGoogle()">Salir</button>
      `;
      return;
    }
    c.innerHTML = `
      <button class="google-auth-btn" type="button" onclick="window.triggerGoogleLogin()">
        <span>👤</span> Iniciar sesión
      </button>
    `;
  }

  global.triggerGoogleLogin = openAuthModal;
  global.logoutGoogle = logoutUser;
  global.handleCredentialResponse = handleGoogleCredential;
  global.renderAuthNavbar = renderAuthNavbar;

  global.addEventListener('DOMContentLoaded', () => {
    renderAuthNavbar();
    if (CLIENT_ID && global.google?.accounts?.id) {
      global.google.accounts.id.initialize({ client_id: CLIENT_ID, callback: handleGoogleCredential });
    }
  });
})(window);
