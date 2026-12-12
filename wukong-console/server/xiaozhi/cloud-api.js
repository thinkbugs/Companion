'use strict';

const log = require('./logger');
const { CloudChat } = require('./providers/cloud-chat');

const profileCache = new Map();

function endpoint(cfg, path) {
  return `${String(cfg.baseUrl || '').replace(/\/+$/, '')}${path}`;
}

async function getProfile(cfg) {
  if (!cfg || !cfg.apiKey) return null;
  const code = cfg.profileCode || 'service_consultant';
  const hit = profileCache.get(code);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(endpoint(cfg, '/profiles'), {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const list = (json && (json.data || json.profiles)) || [];
    const profile = Array.isArray(list) ? list.find((p) => p && p.code === code) : null;
    if (profile) profileCache.set(code, { at: Date.now(), data: profile });
    return profile;
  } catch (e) {
    if (hit) return hit.data;
    log.warn(`读取云班长人设失败: ${e.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchKnowledge(cfg, query, limit) {
  if (!cfg || !cfg.apiKey) return { sources: [], error: '未配置云班长 Open API Key' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const url = `${endpoint(cfg, '/knowledge/search')}?q=${encodeURIComponent(String(query || '').slice(0, 200))}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const data = (json && json.data) || {};
    const sources = Array.isArray(data.sources) ? data.sources : [];
    return {
      query: data.query || query,
      mode: data.mode || '',
      article_count: data.article_count || 0,
      sources: sources.slice(0, limit || 4),
    };
  } catch (e) {
    log.warn(`平台知识检索失败: ${e.message}`);
    return { sources: [], error: e.name === 'AbortError' ? '检索超时' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

async function askAssistant(cfg, query) {
  if (!cfg || !cfg.apiKey) return { content: '', sources: [], error: '未配置云班长 Open API Key' };
  const provider = new CloudChat(cfg);
  const messages = [{ role: 'user', content: String(query || '').slice(0, 2000) }];
  let content = '';
  let sources = [];
  try {
    for await (const ev of provider.streamChat(messages, { onSources: (list) => { sources = list; } })) {
      if (ev.type === 'delta') content += ev.text;
      else if (ev.type === 'sources') sources = ev.sources;
      else if (ev.type === 'error') return { content, sources, error: ev.error };
    }
  } catch (e) {
    return { content, sources, error: e.message };
  }
  return { content: content.trim(), sources, error: null };
}

function knowledgeText(result) {
  if (!result || !Array.isArray(result.sources) || !result.sources.length) {
    return '没有检索到相关信息。请明确告诉用户：我这边暂时没查到，可以帮您问问服务站；不要编造，不要说“资料里没有”或“建议转人工”。';
  }
  const lines = result.sources.slice(0, 3).map((s, i) => {
    const title = String(s.title || '').trim();
    const excerpt = String(s.excerpt || '').replace(/\s+/g, ' ').trim();
    return `[信息${i + 1}] ${title ? title + '：' : ''}${excerpt.slice(0, 320)}`;
  });
  return `检索到 ${result.article_count || result.sources.length} 条相关信息。只依据以下信息回答，不要编造；信息不足就说“我这边暂时没查到”。不要逐字念，也不要说“资料里”。\n${lines.join('\n')}`;
}

module.exports = {
  getProfile,
  searchKnowledge,
  askAssistant,
  knowledgeText,
};
