'use strict';

const db = require('./db');

const TTL = 15 * 60 * 1000;
const cache = new Map();

const WMO = {
  0: '晴', 1: '大致晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨', 85: '小阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴小冰雹', 99: '雷阵雨伴大冰雹',
};

const LOCATIONS = [
  { keys: ['浉河'], city: '信阳', district: '浉河区', latitude: 32.116, longitude: 114.056 },
  { keys: ['平桥'], city: '信阳', district: '平桥区', latitude: 32.101, longitude: 114.126 },
  { keys: ['信阳'], city: '信阳', district: '', latitude: 32.147, longitude: 114.091 },
  { keys: ['郑州'], city: '郑州', district: '', latitude: 34.746, longitude: 113.625 },
  { keys: ['洛阳'], city: '洛阳', district: '', latitude: 34.619, longitude: 112.454 },
  { keys: ['南阳'], city: '南阳', district: '', latitude: 32.991, longitude: 112.528 },
  { keys: ['开封'], city: '开封', district: '', latitude: 34.797, longitude: 114.307 },
  { keys: ['新乡'], city: '新乡', district: '', latitude: 35.303, longitude: 113.926 },
  { keys: ['许昌'], city: '许昌', district: '', latitude: 34.035, longitude: 113.852 },
  { keys: ['驻马店'], city: '驻马店', district: '', latitude: 32.980, longitude: 114.024 },
  { keys: ['周口'], city: '周口', district: '', latitude: 33.625, longitude: 114.697 },
  { keys: ['商丘'], city: '商丘', district: '', latitude: 34.414, longitude: 115.656 },
  { keys: ['北京'], city: '北京', district: '', latitude: 39.904, longitude: 116.407 },
  { keys: ['上海'], city: '上海', district: '', latitude: 31.230, longitude: 121.474 },
];

function matchLocation(text) {
  const s = String(text || '');
  if (!s) return null;
  for (const loc of LOCATIONS) {
    if (loc.keys.some((k) => s.includes(k))) return { ...loc };
  }
  return null;
}

function cleanCity(text) {
  return String(text || '')
    .replace(/退役军人服务站|退役军人服务中心|退役军人|服务站|服务中心|服务/g, '')
    .replace(/[省市区县镇乡街道]/g, ' ')
    .trim()
    .split(/\s+/).filter(Boolean).pop() || '';
}

async function geocode(city) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
  const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error(`geocode HTTP ${res.status}`);
  const j = await res.json();
  const hit = Array.isArray(j.results) ? j.results[0] : null;
  if (!hit || hit.country_code !== 'CN') throw new Error(`无法确认「${city}」的国内位置`);
  return {
    city: hit.name || city, district: hit.admin2 || '', latitude: hit.latitude, longitude: hit.longitude,
  };
}

async function resolveLocation(device, overrideCity) {
  if (overrideCity) {
    const hit = matchLocation(overrideCity);
    if (hit) return { ...hit, source: 'override' };
    try { return { ...(await geocode(overrideCity)), source: 'geocode' }; } catch (e) { return { error: e.message }; }
  }
  const org = device && device.org_id ? db.get('SELECT * FROM orgs WHERE id = ?', device.org_id) : null;
  const text = [org && org.region, org && org.name].filter(Boolean).join(' ');
  const hit = matchLocation(text);
  if (hit) return { ...hit, orgName: (org && org.name) || '', source: 'org' };
  const city = cleanCity(text);
  if (!city) return { error: '机构未配置城市，无法获取天气' };
  try { return { ...(await geocode(city)), source: 'geocode' }; } catch (e) { return { error: e.message }; }
}

async function getForDevice(device, overrideCity, opts = {}) {
  const date = opts && opts.date === 'tomorrow' ? 'tomorrow' : 'today';
  const loc = await resolveLocation(device, overrideCity);
  if (loc.error) return { ok: false, error: loc.error };
  const key = `${loc.latitude.toFixed(2)},${loc.longitude.toFixed(2)},${date}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < TTL) return { ...cached.data, cached: true };
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}`
      + '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max'
      + `&timezone=auto&forecast_days=${date === 'tomorrow' ? 2 : 1}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`weather HTTP ${res.status}`);
    const j = await res.json();
    const idx = date === 'tomorrow' ? 1 : 0;
    const code = date === 'tomorrow'
      ? Number(j.daily && j.daily.weather_code && j.daily.weather_code[idx])
      : (Number(j.current && j.current.weather_code) || Number(j.daily && j.daily.weather_code && j.daily.weather_code[0]) || 0);
    const weather = WMO[code] || '天气情况暂不明';
    const currentTemp = Math.round(Number(j.current && j.current.temperature_2m));
    const min = Math.round(Number(j.daily && j.daily.temperature_2m_min && j.daily.temperature_2m_min[idx]));
    const max = Math.round(Number(j.daily && j.daily.temperature_2m_max && j.daily.temperature_2m_max[idx]));
    const wind = Math.round(Number(date === 'tomorrow'
      ? (j.daily && j.daily.wind_speed_10m_max && j.daily.wind_speed_10m_max[idx])
      : (j.current && j.current.wind_speed_10m)));
    const precipRaw = j.daily && j.daily.precipitation_probability_max && j.daily.precipitation_probability_max[idx];
    const precip = precipRaw === null || precipRaw === undefined ? null : Math.round(Number(precipRaw));
    const cityText = [loc.city, loc.district].filter(Boolean).join('·') || loc.city;
    const tip = Number.isFinite(max) && Number.isFinite(min) && max - min >= 8 ? '早晚温差较大，注意添衣。' : '';
    const when = date === 'tomorrow' ? '明天' : '今天';
    const windText = Number.isFinite(wind) ? `风速${date === 'tomorrow' ? '约' : ''}${wind}km/h` : '风速暂缺';
    const precipText = precip === null || !Number.isFinite(precip) ? '降水概率暂缺' : `降水概率${precip}%`;
    const tempText = Number.isFinite(min) && Number.isFinite(max)
      ? (min === max ? `气温约${max}℃` : `气温${min}~${max}℃`) : '气温暂缺';
    const currentText = date === 'tomorrow' || !Number.isFinite(currentTemp) ? '' : `，当前${currentTemp}℃`;
    const text = date === 'tomorrow'
      ? `${cityText}明天${weather}，${tempText}，${windText}，${precipText}。${tip}`.trim()
      : `${cityText}今天${weather}，${tempText}${currentText}，${windText}，${precipText}。${tip}`.trim();
    const data = {
      ok: true, provider: 'open-meteo', date, dateLabel: when, cityText, city: loc.city, district: loc.district || '',
      latitude: loc.latitude, longitude: loc.longitude, weather, code,
      temperature: date === 'tomorrow' ? null : currentTemp,
      min: Number.isFinite(min) ? min : null, max: Number.isFinite(max) ? max : null,
      windSpeed: Number.isFinite(wind) ? wind : null,
      precipitationProbability: precip === null || !Number.isFinite(precip) ? null : precip,
      timezone: j.timezone || '', updatedAt: new Date().toISOString(),
      tip, text: text || `${cityText}${when}的天气暂不完整，请以当地预报为准。`,
      fetchedAt: Date.now(), cached: false,
    };
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    return { ok: false, error: `天气服务暂不可用：${e.message}` };
  }
}

module.exports = { getForDevice, resolveLocation, WMO, LOCATIONS };
