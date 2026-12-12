import { defineStore } from 'pinia';
import { api, setCsrf } from '../api/client';

export const useAuth = defineStore('auth', {
  state: () => ({
    user: null,
    loaded: false,
    roles: {},
  }),
  getters: {
    can: (state) => (perm) => {
      if (!state.user) return false;
      const perms = state.user.permissions || [];
      return perms.includes('*') || perms.includes(perm);
    },
  },
  actions: {
    async load() {
      try {
        const data = await api('/api/auth/me');
        this.user = data.user;
        this.roles = data.roles || {};
        setCsrf(data.csrf);
      } catch {
        this.user = null;
      } finally {
        this.loaded = true;
      }
    },
    async login(username, password) {
      const data = await api('/api/auth/login', {
        method: 'POST', body: { username, password }, noCsrf: true,
      });
      this.user = data.user;
      setCsrf(data.csrf);
      if (data.user && data.user.mustChange) return { mustChange: true };
      return { ok: true };
    },
    async logout() {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
      this.user = null;
      setCsrf('');
    },
    async changePassword(oldPassword, newPassword) {
      await api('/api/auth/password', { method: 'POST', body: { oldPassword, newPassword } });
      this.user = null;
      setCsrf('');
    },
  },
});
