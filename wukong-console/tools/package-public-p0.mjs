import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);

const REQUIRED = [
  'server/job-runtime.js', 'server/index.js', 'server/job-scheduler.js', 'server/job-tools.js',
  'server/job-vision.js', 'server/job-artifacts.js', 'server/job-offline.js', 'server/job-budget.js', 'server/vision-registry.js', 'server/skill-market.js', 'server/api.js', 'server/app-api.js', 'server/remote-proxy.js', 'server/wifi.js',
  'server/skill-presets.js', 'server/weather.js', 'server/agent-tools.js',
  'hub/index.js', 'hub/devices.js', 'hub/config.js', 'hub/skills.js', 'hub/ai.js',
  'hub/ai/llm-router.js', 'hub/ai/tts-router.js', 'hub/ai/llm.js', 'hub/ai/tts.js', 'hub/ai/asr.js',
  'hub/kb.js', 'hub/workflows.js', 'hub/embedding.js', 'hub/media.js', 'hub/audio.js', 'hub/logger.js',
  'hub/mini/companion-http.js', 'hub/mini/companion.js', 'hub/mini/sdk.js', 'hub/mini/discovery.js',
  'hub/mini/protobuf.js', 'hub/mini/shell.js', 'hub/mini/bridge.py', 'hub/package.json',
  'vision/app_ort.py', 'vision/requirements-ort.txt', 'vision/yolov8n.onnx',
  'vision/deploy/install-vision.sh', 'vision/deploy/provision-model.sh',
  'vision/deploy/yunbanzhang-vision.service', 'vision/deploy/set-vision-endpoint.mjs',
  'vision/deploy/check-paths.mjs', 'vision/deploy/frpc.toml.example', 'vision/deploy/README-PUBLIC.md',
];

const files = [
  'server/db.js', 'server/companion-direct.js', 'server/robot-compat.js', 'server/robot-realtime.js', 'server/persona-presets.js', 'server/persona-prompt.js', 'server/job-tools.js', 'server/job-runtime.js', 'server/job-scheduler.js',
  'server/job-vision.js', 'server/job-artifacts.js', 'server/job-offline.js', 'server/job-budget.js', 'server/vision-registry.js', 'server/skill-market.js', 'server/job-mock.js', 'server/motion-policy.js', 'server/telephony.js', 'server/wifi.js', 'server/api.js', 'server/app-api.js',
  'server/auth.js', 'server/remote-proxy.js', 'server/index.js',
  'server/skill-presets.js', 'server/weather.js', 'server/agent-tools.js',
  'hub',
  'vision/app.py', 'vision/requirements.txt', 'vision/README.md', 'vision/yolov8n.pt',
  'vision/app_ort.py', 'vision/requirements-ort.txt', 'vision/yolov8n.onnx',
  'vision/deploy',
  'tools/v25-rollback.mjs', 'tools/job-e2e-mock.mjs', 'tools/job-app-e2e.mjs',
  'tools/job-e2e-real.mjs', 'tools/job-tools-timeouts.mjs', 'tools/phone-gateway-agent.mjs', 'tools/package-public-p0.mjs',
  'JOB_AGENT_P0_VERIFY.md',
];
if (!process.argv.includes('--no-web')) files.push('web/dist');

const FORBIDDEN = [
  { re: /^data(\/|$)/, label: 'data/' },
  { re: /^console\.config\.json$/, label: 'console.config.json' },
  { re: /(^|\/)node_modules(\/|$)/, label: 'node_modules/' },
  { re: /^web\/dist\/ota(\/|$)/, label: 'web/dist/ota/' },
  { re: /(^|\/)__pycache__(\/|$)/, label: '__pycache__/' },
  { re: /(^|\/)\.venv[^/]*(\/|$)/, label: '.venv/' },
  { re: /(^|\/)\.env[^/]*$/, label: '.env' },
  { re: /\.local\.json$/, label: '*.local.json' },
  { re: /\.(key|pem|p12|pfx|part|pyc|log)$/, label: 'secret/temp extension' },
  { re: /(^|\/)\.yolov8n\./, label: '.part model temp' },
  { re: /^vision\/models(\/|$)/, label: 'vision/models/ (custom model/train data)' },
  { re: /^vision\/(train|training|dataset)(\/|$)/, label: 'vision/train-data' },
];
const toPosix = (p) => p.split(String.fromCharCode(92)).join('/');
function forbiddenReason(rel) {
  const hit = FORBIDDEN.find((x) => x.re.test(rel));
  return hit ? hit.label : '';
}
function walk(rel) {
  const abs = path.join(root, rel);
  const st = fs.statSync(abs);
  if (st.isFile()) return [rel];
  return fs.readdirSync(abs).sort()
    .filter((name) => !(rel === 'web/dist' && name === 'ota'))
    .map((name) => path.posix.join(rel, name))
    .filter((child) => !forbiddenReason(child))
    .flatMap((child) => walk(child));
}

for (const f of files) {
  if (!fs.existsSync(path.join(root, f))) throw new Error(`missing: ${f}`);
}
const all = files.flatMap(walk);
for (const rel of all) {
  const reason = forbiddenReason(rel);
  if (reason) throw new Error(`forbidden file selected (${reason}): ${rel}`);
}
const missingBefore = REQUIRED.filter((f) => !all.includes(f));
if (missingBefore.length) throw new Error(`required file missing before tar: ${missingBefore.join(', ')}`);
if (!process.argv.includes('--no-web') && !all.some((f) => f === 'web/dist/index.html')) {
  throw new Error('web/dist/index.html missing');
}

const manifest = all.map((rel) => {
  const buf = fs.readFileSync(path.join(root, rel));
  return `${crypto.createHash('sha256').update(buf).digest('hex')}  ${buf.length.toString().padStart(9)}  ${rel}`;
});

const tarName = `public-p0-${ts}.tar.gz`;
const manifestName = `MANIFEST-${ts}.txt`;
const tarPath = path.join(outDir, tarName);
const manifestPath = path.join(outDir, manifestName);
const header = [
  '# YunBanZhang P0 backend+vision public package',
  `# generated: ${new Date().toISOString()}`,
  '# target: /www/wwwroot/yunbanzhang',
  '# files: ' + all.length,
  '# exclude: data/, console.config.json, node_modules/, web/dist/ota/, __pycache__/, .venv/, .env*, *.local.json, *.key/*.pem/*.p12, *.part, vision/models/, vision/train*',
  '',
].join('\n');
fs.writeFileSync(manifestPath, header + manifest.join('\n') + '\n');

const tarFiles = all.concat([toPosix(path.relative(root, manifestPath))]);
const tarRel = toPosix(path.relative(root, tarPath));
execFileSync('tar', ['-czf', tarRel, '-C', '.', ...tarFiles], { cwd: root, stdio: 'pipe' });

const list = execFileSync('tar', ['-tzf', tarRel], { cwd: root, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
const listSet = new Set(list);
const tarMissingRequired = REQUIRED.filter((f) => !listSet.has(f));
const tarForbidden = list.filter((rel) => forbiddenReason(rel));
const allowed = new Set(tarFiles);
const tarUnexpected = list.filter((rel) => !allowed.has(rel));
if (tarMissingRequired.length || tarForbidden.length || tarUnexpected.length) {
  throw new Error(`tar verification failed: missing=${tarMissingRequired.join(',')} forbidden=${tarForbidden.join(',')} unexpected=${tarUnexpected.join(',')}`);
}

const tarBuf = fs.readFileSync(tarPath);
const sha = crypto.createHash('sha256').update(tarBuf).digest('hex');
console.log(JSON.stringify({
  ok: true,
  package: path.relative(root, tarPath),
  bytes: tarBuf.length,
  sha256: sha,
  manifest: path.relative(root, manifestPath),
  files: all.length,
  tarEntries: list.length,
  required: Object.fromEntries(REQUIRED.map((f) => [f, listSet.has(f)])),
  excludedVerified: Object.fromEntries(FORBIDDEN.map((x) => [x.label, list.filter((rel) => x.re.test(rel)).length])),
  includes: {
    model: all.find((x) => x.endsWith('yolov8n.pt')),
    onnx: all.find((x) => x.endsWith('yolov8n.onnx')),
    appOrt: all.includes('vision/app_ort.py'),
    requirementsOrt: all.includes('vision/requirements-ort.txt'),
    remoteProxy: all.includes('server/remote-proxy.js'),
    jobScheduler: all.includes('server/job-scheduler.js'),
    serverIndex: all.includes('server/index.js'),
    jobVision: all.includes('server/job-vision.js'),
    jobArtifacts: all.includes('server/job-artifacts.js'),
    jobOffline: all.includes('server/job-offline.js'),
    jobBudget: all.includes('server/job-budget.js'),
    visionRegistry: all.includes('server/vision-registry.js'),
    skillMarket: all.includes('server/skill-market.js'),
    jobTools: all.includes('server/job-tools.js'),
    api: all.includes('server/api.js'),
    appApi: all.includes('server/app-api.js'),
    skillPresets: all.includes('server/skill-presets.js'),
    weather: all.includes('server/weather.js'),
    agentTools: all.includes('server/agent-tools.js'),
    hubSourceCount: all.filter((x) => x.startsWith('hub/')).length,
    hub: {
      index: all.includes('hub/index.js'), devices: all.includes('hub/devices.js'), config: all.includes('hub/config.js'),
      skills: all.includes('hub/skills.js'), ai: all.includes('hub/ai.js'),
    },
    visionDeploy: all.filter((x) => x.startsWith('vision/deploy/')),
    web: all.some((x) => x.startsWith('web/dist/')),
  },
}, null, 2));
