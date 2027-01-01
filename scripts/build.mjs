#!/usr/bin/env node
/**
 * Zero-dependency multi-browser build & static security audit script for Yupi's X Helper.
 *
 * Outputs:
 *   dist/chrome/   -> Chrome, Edge, Brave, Arc, Opera, Vivaldi (Chromium MV3)
 *   dist/firefox/  -> Firefox 128+ Desktop & Android (MV3 + gecko data_collection_permissions: none)
 *   dist/safari/   -> Safari macOS & iOS Web Extension (MV3 + safari-injector fallback)
 *   userscript/yupi-x-helper.user.js -> Tampermonkey / Violentmonkey / ScriptCat / Stay
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const USERSCRIPT_DIR = path.join(ROOT, 'userscript');

const args = new Set(process.argv.slice(2));
const AUDIT_ONLY = args.has('--audit-only');
const CREATE_ZIP = args.has('--zip');

const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const VERSION = baseManifest.version;

// ============================================================================
// 1. Static Security Audit (Guarantees zero network requests / zero tracking)
// ============================================================================
function runSecurityAudit() {
  const srcDir = path.join(ROOT, 'src');
  const jsFiles = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(srcDir, f));

  const forbiddenPatterns = [
    { name: 'fetch() network call', regex: /\bfetch\s*\(/ },
    { name: 'XMLHttpRequest network call', regex: /\bXMLHttpRequest\b/ },
    { name: 'navigator.sendBeacon', regex: /\bsendBeacon\s*\(/ },
    { name: 'WebSocket connection', regex: /\bnew\s+WebSocket\b/ },
    { name: 'document.cookie access', regex: /\bdocument\.cookie\b/ },
    { name: 'eval() dynamic execution', regex: /\beval\s*\(/ },
    { name: 'new Function() dynamic execution', regex: /\bnew\s+Function\b/ },
    { name: 'innerHTML assignment (XSS risk)', regex: /\.innerHTML\s*=/ },
    { name: 'outerHTML assignment (XSS risk)', regex: /\.outerHTML\s*=/ },
    { name: 'insertAdjacentHTML (XSS risk)', regex: /\.insertAdjacentHTML\s*\(/ },
    { name: 'document.write', regex: /\bdocument\.write\s*\(/ },
  ];

  const violations = [];
  for (const filePath of jsFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    // Strip line comments and block comments so comment notes don't false-positive
    const stripped = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    for (const rule of forbiddenPatterns) {
      if (rule.regex.test(stripped)) {
        violations.push(`${path.relative(ROOT, filePath)}: forbidden pattern "${rule.name}"`);
      }
    }
  }

  // Verify manifest has only minimal safe permissions
  const allowedPermissions = new Set(['storage', 'activeTab']);
  for (const perm of baseManifest.permissions || []) {
    if (!allowedPermissions.has(perm)) {
      violations.push(`manifest.json: unexpected permission "${perm}"`);
    }
  }
  if (baseManifest.host_permissions && baseManifest.host_permissions.length > 0) {
    violations.push('manifest.json: host_permissions should remain empty (use content_scripts.matches only)');
  }

  // Verify JS syntax with node --check
  for (const filePath of jsFiles) {
    execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
  }

  if (violations.length > 0) {
    console.error('❌ Security audit FAILED:\n' + violations.map((v) => `  - ${v}`).join('\n'));
    process.exit(1);
  }

  console.log(
    `✅ Security audit PASSED (${jsFiles.length} scripts verified: 0 network calls, 0 cookie access, 0 innerHTML/eval, minimal permissions).`
  );
}

// ============================================================================
// 2. File Copy & Manifest Generators
// ============================================================================
function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function copyCommonAssets(targetDir, includeSafariInjector = false) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  copyRecursive(path.join(ROOT, 'icons'), path.join(targetDir, 'icons'));

  const srcTarget = path.join(targetDir, 'src');
  fs.mkdirSync(srcTarget, { recursive: true });
  const files = [
    'content-main.js',
    'content-bridge.js',
    'popup.html',
    'popup.css',
    'popup.js',
  ];
  if (includeSafariInjector) {
    files.push('safari-injector.js');
  }
  for (const f of files) {
    fs.copyFileSync(path.join(ROOT, 'src', f), path.join(srcTarget, f));
  }
}

function buildChrome() {
  const outDir = path.join(DIST, 'chrome');
  copyCommonAssets(outDir, false);
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(baseManifest, null, 2) + '\n',
    'utf8'
  );
  console.log(`📦 Built Chrome / Edge / Brave / Arc package -> ${path.relative(ROOT, outDir)}`);
  return outDir;
}

function buildFirefox() {
  const outDir = path.join(DIST, 'firefox');
  copyCommonAssets(outDir, false);

  const firefoxManifest = {
    ...baseManifest,
    browser_specific_settings: {
      gecko: {
        id: 'yupi-x-helper@liyupi.github.io',
        strict_min_version: '128.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
      gecko_android: {
        strict_min_version: '128.0',
      },
    },
  };

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(firefoxManifest, null, 2) + '\n',
    'utf8'
  );
  console.log(`🦊 Built Firefox (Desktop & Android MV3) package -> ${path.relative(ROOT, outDir)}`);
  return outDir;
}

function buildSafari() {
  const outDir = path.join(DIST, 'safari');
  copyCommonAssets(outDir, true);

  const matches = [
    'https://x.com/*',
    'https://twitter.com/*',
    'https://mobile.x.com/*',
    'https://mobile.twitter.com/*',
  ];

  // Safari-compatible MV3: loads content-main.js into MAIN world via web_accessible_resources
  // so it works across Safari 15.4 / 16 / 17 / 18+ on macOS and iOS.
  const safariManifest = {
    ...baseManifest,
    content_scripts: [
      {
        matches,
        js: ['src/safari-injector.js', 'src/content-bridge.js'],
        run_at: 'document_start',
      },
    ],
    web_accessible_resources: [
      {
        resources: ['src/content-main.js'],
        matches,
      },
    ],
  };

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(safariManifest, null, 2) + '\n',
    'utf8'
  );
  console.log(`🧭 Built Safari Web Extension package -> ${path.relative(ROOT, outDir)}`);
  return outDir;
}

function buildUserscript() {
  fs.mkdirSync(USERSCRIPT_DIR, { recursive: true });
  const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'content-main.js'), 'utf8');

  const header = `// ==UserScript==
// @name         Yupi's X Helper — Restore X/Twitter Timeline View Counts
// @name:zh-CN   鱼皮的 X 助手 — 恢复 X/推特时间线曝光量（保留底部 Grok）
// @namespace    https://github.com/liyupi/yupi-x-helper
// @version      ${VERSION}
// @description  Restore X (Twitter) timeline view counts while keeping the new Grok button. 100% native UI, exact official counts, zero extra network requests.
// @description:zh-CN 纯本地恢复 X (Twitter) 主页与时间线曝光量（浏览数），保留新版底部 Grok 按钮，100% 官方同款样式，零额外请求。
// @author       liyupi (程序员鱼皮)
// @homepageURL  https://github.com/liyupi/yupi-x-helper
// @supportURL   https://github.com/liyupi/yupi-x-helper/issues
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.x.com/*
// @match        https://mobile.twitter.com/*
// @icon         https://raw.githubusercontent.com/liyupi/yupi-x-helper/main/icons/icon128.png
// @run-at       document-start
// @grant        unsafeWindow
// ==/UserScript==

`;

  const fullUserscript = header + mainSource;
  const repoUserscriptPath = path.join(USERSCRIPT_DIR, 'yupi-x-helper.user.js');
  const distUserscriptPath = path.join(DIST, 'yupi-x-helper.user.js');
  fs.writeFileSync(repoUserscriptPath, fullUserscript, 'utf8');
  fs.writeFileSync(distUserscriptPath, fullUserscript, 'utf8');
  execFileSync(process.execPath, ['--check', repoUserscriptPath], { stdio: 'pipe' });
  console.log(`🐒 Built Universal Userscript -> ${path.relative(ROOT, repoUserscriptPath)}`);
}

function zipDir(dirPath, zipName) {
  const zipPath = path.join(DIST, zipName);
  fs.rmSync(zipPath, { force: true });
  execFileSync('zip', ['-rq', zipPath, '.'], { cwd: dirPath, stdio: 'pipe' });
  const sizeKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
  console.log(`🗜️  Packaged ${path.relative(ROOT, zipPath)} (${sizeKb} KB)`);
}

// ============================================================================
// Run
// ============================================================================
runSecurityAudit();

if (!AUDIT_ONLY) {
  fs.mkdirSync(DIST, { recursive: true });
  const chromeDir = buildChrome();
  const firefoxDir = buildFirefox();
  const safariDir = buildSafari();
  buildUserscript();

  if (CREATE_ZIP) {
    zipDir(chromeDir, `yupi-x-helper-chrome-edge-v${VERSION}.zip`);
    zipDir(firefoxDir, `yupi-x-helper-firefox-v${VERSION}.zip`);
    zipDir(safariDir, `yupi-x-helper-safari-v${VERSION}.zip`);
  }
}
