'use strict';

const db = require('./db');
const config = require('./config');
const { now, sha256, randomToken, safeEqual, verifyPassword, hashPassword } = require('./util');

const COOKIE = 'wc_sid';

const ROLES = {
  super_admin: {
    label: '超级管理员',
    scope: 'global',
    permissions: ['*'],
  },
  hq_admin: {
    label: '总部运营',
    scope: 'global',
    permissions: [
      'dashboard:read', 'devices:read', 'devices:write', 'devices:command',
      'scenes:read', 'scenes:write', 'personas:read', 'personas:write', 'bindings:write',
      'kb:read', 'kb:write', 'kb:submit', 'kb:publish', 'conversations:read',
      'memories:read', 'memories:write', 'alerts:read', 'alerts:write',
      'phrases:read', 'phrases:write', 'hub:test', 'settings:read',
      'skills:read', 'skills:write', 'workflows:read', 'workflows:write',
      'orchestrations:read', 'orchestrations:write', 'apikeys:read',
      'media:read', 'media:write', 'actions:read', 'actions:write',
      'faces:read', 'faces:write', 'handoffs:read', 'handoffs:write',
      'leads:read', 'leads:write', 'reviews:read', 'reviews:write',
      'calls:read', 'calls:write', 'orgs:read', 'orgs:write',
      'users:read', 'users:write', 'audit:read', 'content:read', 'content:write', 'content:review', 'jobs:read', 'jobs:write', 'jobs:run', 'approvals:read', 'approvals:write', 'vision:read', 'shifts:write',
    ],
  },
  ops_admin: {
    label: '运营管理员',
    scope: 'global',
    permissions: [
      'dashboard:read', 'devices:read', 'devices:write', 'devices:command',
      'scenes:read', 'scenes:write', 'personas:read', 'personas:write', 'bindings:write',
      'kb:read', 'conversations:read', 'conversations:delete',
      'memories:read', 'memories:write', 'alerts:read', 'alerts:write',
      'phrases:read', 'phrases:write', 'hub:test', 'settings:read',
      'skills:read', 'skills:write', 'workflows:read', 'workflows:write',
      'orchestrations:read', 'orchestrations:write',
      'apikeys:read', 'apikeys:write',
      'media:read', 'media:write',
      'actions:read', 'actions:write', 'faces:read', 'faces:write', 'handoffs:read', 'handoffs:write',
      'leads:read', 'leads:write', 'reviews:read', 'calls:read', 'calls:write', 'calls:dial', 'orgs:read', 'content:read', 'content:write', 'jobs:read', 'jobs:write', 'jobs:run', 'approvals:read', 'approvals:write', 'vision:read', 'shifts:write',
    ],
  },
  city_manager: {
    label: '城市运营中心',
    scope: 'subtree',
    permissions: [
      'dashboard:read', 'devices:read', 'devices:write', 'devices:command',
      'scenes:read', 'personas:read', 'bindings:write',
      'kb:read', 'conversations:read', 'memories:read', 'memories:write',
      'alerts:read', 'alerts:write', 'hub:test',
      'skills:read', 'workflows:read', 'orchestrations:read', 'orchestrations:write',
      'media:read', 'actions:read', 'faces:read', 'faces:write', 'handoffs:read', 'handoffs:write',
      'leads:read', 'leads:write', 'reviews:read', 'reviews:write',
      'calls:read', 'calls:write', 'orgs:read', 'users:read', 'users:write', 'content:read', 'jobs:read', 'jobs:run', 'approvals:read', 'approvals:write', 'vision:read',
    ],
  },
  kb_editor: {
    label: '知识运营',
    scope: 'global',
    permissions: [
      'dashboard:read', 'devices:read', 'scenes:read', 'personas:read',
      'kb:read', 'kb:write', 'kb:submit', 'kb:publish', 'kb:delete',
      'phrases:read', 'phrases:write', 'conversations:read', 'hub:test',
      'skills:read', 'workflows:read', 'orchestrations:read', 'media:read', 'handoffs:read',
      'actions:read',
      'leads:read', 'reviews:read', 'reviews:write', 'content:read',
    ],
  },
  station_manager: {
    label: '服务站站长',
    scope: 'subtree',
    permissions: [
      'dashboard:read', 'devices:read', 'devices:write', 'devices:command',
      'conversations:read', 'memories:read', 'alerts:read', 'kb:read',
      'scenes:read', 'personas:read', 'bindings:write',
      'skills:read', 'workflows:read', 'orchestrations:read', 'media:read', 'actions:read',
      'faces:read', 'faces:write', 'handoffs:read', 'handoffs:write',
      'leads:read', 'leads:write', 'reviews:read', 'calls:read', 'orgs:read', 'users:read', 'content:read',
      'jobs:read', 'jobs:run', 'approvals:read', 'approvals:write', 'vision:read',
    ],
  },
  advisor: {
    label: '服务站顾问',
    scope: 'org',
    permissions: [
      'dashboard:read', 'devices:read', 'devices:write', 'devices:command',
      'conversations:read', 'memories:read', 'alerts:read', 'kb:read',
      'scenes:read', 'personas:read', 'skills:read', 'workflows:read',
      'orchestrations:read', 'media:read', 'actions:read',
      'leads:read', 'leads:write', 'reviews:read', 'orgs:read',
    ],
  },
  auditor: {
    label: '审计员',
    scope: 'global',
    permissions: [
      'dashboard:read', 'audit:read', 'conversations:read', 'devices:read',
      'kb:read', 'alerts:read', 'skills:read', 'workflows:read', 'orchestrations:read', 'media:read', 'actions:read',
      'faces:read', 'handoffs:read', 'leads:read', 'reviews:read', 'calls:read', 'orgs:read', 'content:read',
    ],
  },
};

function permissionsOf(role) {
  const def = ROLES[role];
  if (!def) return [];
  return def.permissions.includes('*') ? ['*'] : def.permissions.slice();
}

function can(user, permission) {
  if (!user) return false;
  const perms = permissionsOf(user.role);
  return perms.includes('*') || perms.includes(permission);
}

function cookieValue(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === COOKIE) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

function sessionCookie(id, ttlHours) {
  const maxAge = Math.round(ttlHours * 3600);
  return `${COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function publicUser(row) {
  if (!row) return null;
  const role = ROLES[row.role] || {};
  return {
    id: row.id, username: row.username, displayName: row.display_name,
    role: row.role, roleLabel: role.label || row.role,
    dataScope: role.scope || 'global',
    orgId: row.org_id, status: row.status, mustChange: !!row.must_change,
    permissions: permissionsOf(row.role),
  };
}

function currentSession(req) {
  const sid = cookieValue(req);
  if (!sid) return null;
  const row = db.get(
    `SELECT s.*, u.id AS u_id, u.username, u.display_name, u.role, u.org_id, u.status, u.must_change
     FROM admin_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`, sha256(sid), now()
  );
  if (!row || row.status !== 'active') return null;
  return {
    id: sid,
    csrf: row.csrf,
    user: publicUser({
      id: row.u_id, username: row.username, display_name: row.display_name,
      role: row.role, org_id: row.org_id, status: row.status, must_change: row.must_change,
    }),
  };
}

const attempts = new Map();

function loginAllowed(ip, username) {
  const key = `${ip}|${username}`;
  const item = attempts.get(key);
  if (!item) return true;
  if (now() - item.first > 10 * 60 * 1000) {
    attempts.delete(key);
    return true;
  }
  return item.count < 5;
}

function recordFailure(ip, username) {
  const key = `${ip}|${username}`;
  const item = attempts.get(key);
  if (!item || now() - item.first > 10 * 60 * 1000) {
    attempts.set(key, { first: now(), count: 1 });
  } else {
    item.count += 1;
  }
}

function resetAttempts(username) {
  const suffix = `|${username}`;
  for (const key of attempts.keys()) if (key.endsWith(suffix)) attempts.delete(key);
}

function login(username, password, ip, ua) {
  if (!loginAllowed(ip, username)) return { error: '尝试次数过多，请 10 分钟后再试', code: 429 };
  const row = db.get('SELECT * FROM users WHERE username = ?', String(username || ''));
  if (!row || row.status !== 'active' || !verifyPassword(password, row.password)) {
    if (row) recordFailure(ip, username);
    return { error: '用户名或密码错误', code: 401 };
  }
  attempts.delete(`${ip}|${username}`);
  const sid = randomToken(32);
  const csrf = randomToken(24);
  const ttlHours = Number(config.get().sessionTtlHours) || 12;
  db.run('INSERT INTO admin_sessions (id, user_id, csrf, ip, ua, created_at, expires_at) VALUES (?,?,?,?,?,?,?)',
    sha256(sid), row.id, csrf, ip || '', String(ua || '').slice(0, 300), now(), now() + ttlHours * 3600 * 1000);
  db.run('UPDATE users SET last_login = ? WHERE id = ?', now(), row.id);
  db.audit({ actorId: row.id, actorName: row.display_name, action: 'auth.login', target: row.username, ip, ua });
  return {
    cookie: sessionCookie(sid, ttlHours),
    user: publicUser(row),
    csrf,
  };
}

function logout(session, ip, ua) {
  if (!session) return;
  db.run('DELETE FROM admin_sessions WHERE id = ?', sha256(session.id));
  db.audit({ actorId: session.user.id, actorName: session.user.displayName, action: 'auth.logout', target: session.user.username, ip, ua });
}

function changePassword(userId, oldPassword, newPassword) {
  const row = db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!row) return { error: '用户不存在', code: 404 };
  if (!verifyPassword(oldPassword, row.password)) return { error: '原密码不正确', code: 400 };
  if (String(newPassword || '').length < 8) return { error: '新密码至少 8 位', code: 400 };
  db.run('UPDATE users SET password = ?, must_change = 0 WHERE id = ?', hashPassword(newPassword), userId);
  db.run('DELETE FROM admin_sessions WHERE user_id = ?', userId);
  return { ok: true };
}

function csrfOk(req, session) {
  if (!session) return false;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const header = req.headers['x-csrf-token'] || '';
  return safeEqual(header, session.csrf);
}

module.exports = {
  ROLES, COOKIE, permissionsOf, can, currentSession, login, logout, changePassword, resetAttempts,
  csrfOk, publicUser, clearCookie, sessionCookie, hashPassword,
};
