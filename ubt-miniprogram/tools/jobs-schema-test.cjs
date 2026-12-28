#!/usr/bin/env node
// 校验 paramsSchema 内部字段过滤：release 隐藏 mock/internal，develop 保留并标注“仅演示”。
const fs = require('fs');
const path = require('path');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function load(envVersion) {
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion } }),
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {},
  };
  delete require.cache[require.resolve(path.join(__dirname, '..', 'utils', 'jobs-util'))];
  delete require.cache[require.resolve(path.join(__dirname, '..', 'utils', 'util'))];
  return require(path.join(__dirname, '..', 'utils', 'jobs-util'));
}

const JOB = {
  id: 1, code: 'receptionist', name: '前台接待员', role: 'receptionist',
  paramsSchema: {
    type: 'object',
    properties: {
      mock: { type: 'boolean', description: '使用模拟设备数据' },
      area: { type: 'string', description: '接待区域' },
      debugToken: { type: 'string', internal: true },
    },
  },
};

const release = load('release').normalizeJob(JOB);
const releaseNames = release.paramSchema.map((f) => f.name);
check('release 隐藏 mock', releaseNames.indexOf('mock') < 0, JSON.stringify(releaseNames));
check('release 隐藏 internal 字段', releaseNames.indexOf('debugToken') < 0);
check('release 保留业务参数', releaseNames.indexOf('area') >= 0);

const develop = load('develop').normalizeJob(JOB);
const developNames = develop.paramSchema.map((f) => f.name);
check('develop 保留 mock', developNames.indexOf('mock') >= 0);
const mockField = develop.paramSchema.find((f) => f.name === 'mock');
check('develop 标注“仅演示”', !!mockField && /仅演示/.test(mockField.label), mockField ? mockField.label : '');

const evidence = {
  at: new Date().toISOString(),
  release: releaseNames,
  develop: developNames,
  developMockLabel: mockField ? mockField.label : '',
  results,
};
fs.writeFileSync(path.join(__dirname, '..', 'screenshots', 'jobs-schema-evidence.json'), JSON.stringify(evidence, null, 2));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
if (failed.length) process.exitCode = 1;
