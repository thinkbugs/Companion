'use strict';

// 人脸库是目录型数据（注册/删除才变化），读设备一次约 2-20s。
const TTL_MS = 5 * 60 * 1000;
const store = new Map();

function get(sn) {
  const hit = store.get(String(sn || ''));
  if (!hit) return null;
  return { faces: hit.faces, cachedAt: hit.at, fresh: Date.now() - hit.at < TTL_MS };
}

function set(sn, faces) {
  // 设备冷启动/刷新中可能返回空列表，不能覆盖已知人脸
  if (!Array.isArray(faces) || !faces.length) return false;
  store.set(String(sn || ''), { faces, at: Date.now() });
  return true;
}

function invalidate(sn) {
  if (sn) store.delete(String(sn));
  else store.clear();
}

module.exports = { get, set, invalidate, TTL_MS };
