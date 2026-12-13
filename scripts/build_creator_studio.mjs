import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const STUDIO_SRC_DIR = path.join(ROOT_DIR, 'packages', 'creator-studio');
const PLUGIN_SRC_DIR = path.join(ROOT_DIR, 'packages', 'plugin');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const require = createRequire(import.meta.url);
const { BRAND_META, PLUGIN_META } = require(path.join(PLUGIN_SRC_DIR, 'meta.js'));
const {
  BRAND_LOGO_DATA_URI,
  BRAND_BANNER_DATA_URI,
  BRAND_CHARACTER_DATA_URI
} = require(path.join(PLUGIN_SRC_DIR, 'ui', 'brand-assets.js'));

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function updateSha256Sums(distDir) {
  const entries = fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.gitkeep' && e.name !== 'SHA256SUMS.txt')
    .sort((a, b) => a.name.localeCompare(b.name));

  const lines = entries.map((e) => `${sha256File(path.join(distDir, e.name))}  ${e.name}`);
  const sumPath = path.join(distDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumPath, `${lines.join('\n')}\n`, 'utf8');
  return { sumPath, entries: lines };
}

function minifyCss(cssText) {
  return String(cssText || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function main() {
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const tpl = fs.readFileSync(path.join(STUDIO_SRC_DIR, 'index.template.html'), 'utf8');
  const cssRaw = fs.readFileSync(path.join(STUDIO_SRC_DIR, 'studio.css'), 'utf8').replace(/\r\n/g, '\n');
  const css = minifyCss(cssRaw);
  const js = fs.readFileSync(path.join(STUDIO_SRC_DIR, 'studio.js'), 'utf8').replace(/\r\n/g, '\n');

  const ver = PLUGIN_META.version;
  const brand = BRAND_META.brand || 'MiroseV';
  const cssBegin = `/* RisuPotify 플레이리스트 제작기 v${ver} by ${brand} | RISUPOTIFY-STUDIO-CSS-BEGIN v${ver} */`;
  const cssEnd = `/* RISUPOTIFY-STUDIO-CSS-END v${ver} | RisuPotify 플레이리스트 제작기 v${ver} by ${brand} */`;
  const wrappedCss = `${cssBegin}${css}${cssEnd}`;

  const html = tpl
    .replace(/__VERSION__/g, ver)
    .replace(/__BRAND_LOGO_URI__/g, () => BRAND_LOGO_DATA_URI)
    .replace(/__BRAND_BANNER_URI__/g, () => BRAND_BANNER_DATA_URI)
    .replace(/__BRAND_CHARACTER_URI__/g, () => BRAND_CHARACTER_DATA_URI)
    .replace(/__REPO_URL__/g, () => BRAND_META.repoUrl)
    .replace(/__PROFILE_URL__/g, () => BRAND_META.profileUrl)
    .replace('/*__STUDIO_CSS__*/', () => wrappedCss)
    .replace('/*__STUDIO_JS__*/', () => js);

  const outFileName = `RisuPotify_플레이리스트_제작기_v${PLUGIN_META.version}.html`;
  const outPath = path.join(DIST_DIR, outFileName);
  fs.writeFileSync(outPath, html, 'utf8');

  const { sumPath, entries } = updateSha256Sums(DIST_DIR);
  const bytes = Buffer.byteLength(html, 'utf8');
  console.log(`[build_creator_studio] 조립 완료: ${outFileName} (${(bytes / 1024).toFixed(1)} KB)`);
  for (const line of entries) {
    console.log(`[build_creator_studio] SHA-256: ${line}`);
  }
  console.log(`[build_creator_studio] 무결성 파일 갱신: ${path.relative(ROOT_DIR, sumPath)}`);
}

main();
