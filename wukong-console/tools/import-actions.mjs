import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { importBuiltins, importUbxLibrary } = require('../server/action-import');

const source = process.env.ACTION_LIBRARY || 'D:/codeX/ubt-companion/ubx';
const builtins = importBuiltins('action-import');
const ubx = importUbxLibrary(source, 'action-import');
console.log(JSON.stringify({ builtins, ubx, source }, null, 2));
if (!ubx.ok) process.exitCode = 1;
