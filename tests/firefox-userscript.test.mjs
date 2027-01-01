import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeElement(tagName = 'div') {
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    className: '',
    textContent: '',
    dataset: {},
    style: {},
    children,
    parentNode: null,
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    insertBefore(newNode, refNode) {
      newNode.parentNode = this;
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx === -1) children.push(newNode);
      else children.splice(idx, 0, newNode);
      return newNode;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    addEventListener() {},
    contains(target) {
      if (target === this) return true;
      return children.some((c) => c.contains(target));
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matches(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };
  return el;
}

function matches(el, sel) {
  if (sel === '[role="group"]') return el.getAttribute('role') === 'group';
  if (sel === '[data-yupi-views-wrapper="1"]') return el.getAttribute('data-yupi-views-wrapper') === '1';
  if (sel === '[data-yupi-views-link="1"]') return el.getAttribute('data-yupi-views-link') === '1';
  if (sel === '.yupi-xv-inner') return el.className.split(/\s+/).includes('yupi-xv-inner');
  if (sel === '.yupi-xv-count') return el.className.split(/\s+/).includes('yupi-xv-count');
  if (sel.includes('data-testid="like"')) return el.getAttribute('data-testid') === 'like';
  return false;
}

function runInFirefoxXraySandbox({ mode = 'coexist', withPageInitialState = false } = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'content-main.js'), 'utf8');

  const article = makeElement('article');
  article.setAttribute('data-testid', 'tweet');

  const group = makeElement('div');
  group.setAttribute('role', 'group');
  const replySlot = makeElement('div');
  replySlot.className = 'slot-cls';
  const retweetSlot = makeElement('div');
  const likeSlot = makeElement('div');
  const likeBtn = makeElement('button');
  likeBtn.setAttribute('data-testid', 'like');
  likeSlot.appendChild(likeBtn);
  const grokSlot = makeElement('div');
  group.appendChild(replySlot);
  group.appendChild(retweetSlot);
  group.appendChild(likeSlot);
  group.appendChild(grokSlot);
  article.appendChild(group);

  // Simulate Firefox Xray wrapper: __reactFiber$ exists only on wrappedJSObject
  article.wrappedJSObject = {
    __reactFiber$firefox: {
      memoizedProps: {
        tweet: {
          id_str: '1900000000000000001',
          user: { screen_name: 'tester' },
          views: { count: '219', state: 'EnabledWithCount' },
        },
      },
      return: null,
    },
  };
  group.wrappedJSObject = {
    __reactFiber$firefox: {
      memoizedProps: {
        liveCounts: { viewCount: 219, viewCountState: 'EnabledWithCount' },
      },
      return: null,
    },
  };

  const head = makeElement('head');
  const body = makeElement('body');
  body.appendChild(article);

  const document = {
    documentElement: { lang: 'en', appendChild: (n) => head.appendChild(n) },
    head,
    body,
    hidden: false,
    getElementById(id) {
      return head.children.find((c) => c.id === id) || null;
    },
    createElement(tag) {
      return makeElement(tag);
    },
    createElementNS(_ns, tag) {
      return makeElement(tag);
    },
    querySelectorAll(sel) {
      if (sel === 'article[data-testid="tweet"]') return [article];
      return body.querySelectorAll(sel);
    },
  };

  const storage = new Map();
  storage.set(
    '__yupi_x_helper_config__',
    JSON.stringify({ configVersion: 2, enabled: true, mode, exactCount: false })
  );

  const pageWindow = {};
  if (withPageInitialState) {
    pageWindow.__INITIAL_STATE__ = {
      featureSwitch: {
        user: { config: { responsive_web_grok_replaces_view_count_enabled: { value: true } } },
        defaultConfig: { responsive_web_grok_replaces_view_count_enabled: { value: true } },
      },
    };
  }

  const sandboxWindow = {
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    getComputedStyle: () => ({ color: 'rgb(113, 118, 123)', fontFamily: 'TwitterChirp' }),
    requestAnimationFrame: (cb) => cb(),
    setInterval: () => 1,
    addEventListener: () => {},
    dispatchEvent: () => {},
  };

  class FakeMutationObserver {
    observe() {}
  }

  const context = vm.createContext({
    window: sandboxWindow,
    unsafeWindow: pageWindow,
    document,
    navigator: { language: 'en-US' },
    MutationObserver: FakeMutationObserver,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  });

  vm.runInContext(source, context);
  return { group, pageWindow };
}

test('userscript declares @grant unsafeWindow for Firefox Tampermonkey compatibility', () => {
  const userscript = fs.readFileSync(
    path.join(ROOT, 'userscript', 'yupi-x-helper.user.js'),
    'utf8'
  );
  assert.match(userscript, new RegExp('//\\s*@grant\\s+unsafeWindow\\b'));
  assert.doesNotMatch(userscript, new RegExp('//\\s*@grant\\s+none\\b'));
});

test('extracts timeline view count from Firefox Xray-wrapped DOM nodes via wrappedJSObject', () => {
  const { group } = runInFirefoxXraySandbox({ mode: 'coexist' });
  const wrapper = group.querySelector('[data-yupi-views-wrapper="1"]');
  assert.ok(wrapper, 'expected view count wrapper to be injected');
  const countSpan = wrapper.querySelector('.yupi-xv-count');
  assert.equal(countSpan?.textContent, '219');
});

test('patches __INITIAL_STATE__ on unsafeWindow in native mode under Firefox sandbox', () => {
  const { pageWindow } = runInFirefoxXraySandbox({
    mode: 'native',
    withPageInitialState: true,
  });
  assert.equal(
    pageWindow.__INITIAL_STATE__.featureSwitch.user.config
      .responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
  assert.equal(
    pageWindow.__INITIAL_STATE__.featureSwitch.defaultConfig
      .responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
});
