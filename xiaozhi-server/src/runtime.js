'use strict';

const config = require('./config');
const { createProviders } = require('./providers');

let providers = createProviders();
const sessions = new Map(); // mac -> active Session

function getProviders() {
  return providers;
}

function reloadProviders() {
  providers = createProviders();
  return providers;
}

function register(session) {
  const mac = session.mac;
  const existing = sessions.get(mac);
  if (existing && existing !== session) {
    try { existing.dispose('replaced'); } catch { /* ignore */ }
  }
  sessions.set(mac, session);
}

function unregister(session) {
  if (sessions.get(session.mac) === session) sessions.delete(session.mac);
}

function getSession(mac) {
  return sessions.get(mac);
}

function listSessions() {
  return [...sessions.values()].map((s) => s.describe());
}

module.exports = {
  getProviders,
  reloadProviders,
  register,
  unregister,
  getSession,
  listSessions,
};
