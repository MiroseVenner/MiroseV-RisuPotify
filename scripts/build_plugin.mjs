import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PLUGIN_SRC_DIR = path.join(ROOT_DIR, 'packages', 'plugin');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const require = createRequire(import.meta.url);
const { PLUGIN_META } = require(path.join(PLUGIN_SRC_DIR, 'meta.js'));

function collectJsFiles(dir, baseDir = dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(fullPath, baseDir));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      results.push({ id: rel, fullPath });
    }
  }
  return results;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function buildBundleSource(modules) {
  const headerDisplayName =
    PLUGIN_META.headerDisplayName ||
    `${PLUGIN_META.displayName} v${PLUGIN_META.version} by ${PLUGIN_META.brand || 'MiroseV'}`;
  const linkLines = Array.isArray(PLUGIN_META.links)
    ? PLUGIN_META.links.map((item) => `//@link ${item.url} ${item.label}`)
    : [];
  const headerLines = [
    `//@name ${PLUGIN_META.name}`,
    `//@display-name ${headerDisplayName}`,
    `//@api ${PLUGIN_META.apiVersion}`,
    `//@version ${PLUGIN_META.version}`,
    ...(PLUGIN_META.updateUrl ? [`//@update-url ${PLUGIN_META.updateUrl}`] : []),
    ...linkLines,
    `//@description ${PLUGIN_META.description}`,
    '',
    '/*',
    ` * ${headerDisplayName}`,
    ` * Author: ${PLUGIN_META.author || 'MiroseV (Mirose Venner)'}`,
    ...(PLUGIN_META.authorFullName ? [` * Full Name: ${PLUGIN_META.authorFullName}`] : []),
    ...(PLUGIN_META.repoUrl ? [` * GitHub: ${PLUGIN_META.repoUrl}`] : []),
    ` * ${PLUGIN_META.noticeUnsupportedForks}`,
    ' * Built from packages/plugin/ by scripts/build_plugin.mjs',
    ' */',
    '(function RisuMusicPluginBundle() {',
    "  'use strict';",
    '',
    '  const __modules = Object.create(null);',
    '  const __cache = Object.create(null);',
    '',
    '  function __normalizePath(parts) {',
    '    const stack = [];',
    '    for (let i = 0; i < parts.length; i += 1) {',
    '      const seg = parts[i];',
    "      if (!seg || seg === '.') continue;",
    "      if (seg === '..') {",
    '        stack.pop();',
    '      } else {',
    '        stack.push(seg);',
    '      }',
    '    }',
    "    return stack.join('/');",
    '  }',
    '',
    '  function __resolve(fromId, request) {',
    "    const fromParts = fromId.split('/');",
    '    fromParts.pop();',
    "    const reqParts = String(request).split('/');",
    '    let resolved = __normalizePath(fromParts.concat(reqParts));',
    "    if (!__modules[resolved] && !resolved.endsWith('.js')) {",
    "      resolved += '.js';",
    '    }',
    '    if (!__modules[resolved]) {',
    "      throw new Error('[RisuPotify] 모듈을 찾을 수 없습니다: ' + request + ' (from ' + fromId + ')');",
    '    }',
    '    return resolved;',
    '  }',
    '',
    '  function __require(id) {',
    '    if (__cache[id]) return __cache[id].exports;',
    '    const mod = { exports: {} };',
    '    __cache[id] = mod;',
    '    const localRequire = function (req) {',
    '      return __require(__resolve(id, req));',
    '    };',
    '    __modules[id](localRequire, mod, mod.exports);',
    '    return mod.exports;',
    '  }',
    ''
  ];

  const moduleBlocks = [];
  for (const mod of modules) {
    const raw = fs.readFileSync(mod.fullPath, 'utf8').replace(/\r\n/g, '\n');
    const indented = raw
      .split('\n')
      .map((line) => (line.length > 0 ? `    ${line}` : ''))
      .join('\n');
    moduleBlocks.push(
      `  __modules[${JSON.stringify(mod.id)}] = function (require, module, exports) {\n${indented}\n  };`
    );
  }

  const footerLines = [
    '',
    "  const { bootstrap } = __require('core/bootstrap.js');",
    '  const __initPromise = Promise.resolve()',
    '    .then(() => bootstrap())',
    '    .catch((err) => {',
    "      if (typeof console !== 'undefined' && typeof console.error === 'function') {",
    "        console.error('[RisuMusic] 초기화 오류:', err && err.message ? err.message : err);",
    '      }',
    '      return { ok: false, error: err && err.message ? err.message : String(err) };',
    '    });',
    '',
    "  if (typeof globalThis !== 'undefined' && typeof globalThis.__RISUMUSIC_TEST_HOOK__ === 'function') {",
    '    globalThis.__RISUMUSIC_TEST_HOOK__({ require: __require, initPromise: __initPromise });',
    '  }',
    '})();',
    ''
  ];

  return [...headerLines, ...moduleBlocks, ...footerLines].join('\n');
}

function updateSha256Sums(distDir) {
  const entries = fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter(
      (e) =>
        e.isFile() &&
        e.name !== '.gitkeep' &&
        e.name !== 'SHA256SUMS.txt'
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  const lines = entries.map((e) => {
    const full = path.join(distDir, e.name);
    const hash = sha256File(full);
    return `${hash}  ${e.name}`;
  });

  const sumPath = path.join(distDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumPath, `${lines.join('\n')}\n`, 'utf8');
  return { sumPath, entries: lines };
}

function main() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const modules = collectJsFiles(PLUGIN_SRC_DIR);
  if (modules.length === 0) {
    throw new Error('packages/plugin/ 아래에 빌드할 JS 모듈이 없습니다.');
  }

  const bundleSource = buildBundleSource(modules);
  const head500 = Buffer.from(bundleSource, 'utf8').subarray(0, 500).toString('utf8');
  const expectedVersionLine = `//@version ${PLUGIN_META.version}`;
  if (!head500.includes(expectedVersionLine)) {
    throw new Error(`500바이트 헤더 규격 위반: 앞 500바이트 내에 "${expectedVersionLine}"가 없습니다.`);
  }

  const outFileName = `RisuPotify_플러그인_v${PLUGIN_META.version}.js`;
  const outPath = path.join(DIST_DIR, outFileName);
  const updateFileName = PLUGIN_META.updateFileName || 'risupotify.js';
  const updateOutPath = path.join(DIST_DIR, updateFileName);

  fs.writeFileSync(outPath, bundleSource, 'utf8');
  fs.writeFileSync(updateOutPath, bundleSource, 'utf8');

  const { sumPath, entries } = updateSha256Sums(DIST_DIR);
  const bytes = Buffer.byteLength(bundleSource, 'utf8');

  console.log(
    `[build_plugin] 조립 완료: ${outFileName} + ${updateFileName} (${modules.length}개 모듈, ${(bytes / 1024).toFixed(1)} KB)`
  );
  for (const line of entries) {
    console.log(`[build_plugin] SHA-256: ${line}`);
  }
  console.log(`[build_plugin] 무결성 파일 갱신: ${path.relative(ROOT_DIR, sumPath)}`);
}

main();
