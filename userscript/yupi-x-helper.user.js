// ==UserScript==
// @name         Yupi's X Helper — Restore X/Twitter Timeline View Counts
// @name:zh-CN   鱼皮的 X 助手 — 恢复 X/推特时间线曝光量（保留底部 Grok）
// @namespace    https://github.com/liyupi/yupi-x-helper
// @version      1.1.0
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

(() => {
  'use strict';

  if (window.__YUPI_X_HELPER_MAIN_LOADED__) return;
  window.__YUPI_X_HELPER_MAIN_LOADED__ = true;

  const STORAGE_KEY = '__yupi_x_helper_config__';
  const EVENT_CONFIG_UPDATE = 'yupi-x-helper:config-update';
  const EVENT_STATUS_REQ = 'yupi-x-helper:status-request';
  const EVENT_STATUS_RES = 'yupi-x-helper:status-response';

  const STYLE_ID = 'yupi-x-helper-style';
  const WRAPPER_ATTR = 'data-yupi-views-wrapper';
  const LINK_ATTR = 'data-yupi-views-link';

  // Official X 4-bar analytics SVG path (extracted from X web bundle)
  const ANALYTICS_SVG_PATH =
    'M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z';

  const CONFIG_VERSION = 2;
  const DEFAULT_CONFIG = {
    configVersion: CONFIG_VERSION,
    enabled: true,
    mode: 'coexist', // 'coexist' (默认：保留底部 Grok + 原版风格曝光量) | 'native' (经典：Grok 移回右上角)
    exactCount: false,
  };

  function normalizeConfig(raw) {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_CONFIG };
    const isOutdated = Number(raw.configVersion) < CONFIG_VERSION;
    return {
      configVersion: CONFIG_VERSION,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_CONFIG.enabled,
      mode: isOutdated
        ? DEFAULT_CONFIG.mode
        : raw.mode === 'native'
          ? 'native'
          : 'coexist',
      exactCount: typeof raw.exactCount === 'boolean' ? raw.exactCount : DEFAULT_CONFIG.exactCount,
    };
  }

  function readConfigSync() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG };
      return normalizeConfig(JSON.parse(raw));
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  let config = readConfigSync();
  let initialNativeSwitchApplied = false;
  const originalNativeTextMap = new WeakMap();

  const runtimeStats = {
    nativePatched: false,
    activeEngine: 'idle', // 'native' | 'coexist' | 'fallback' | 'disabled'
    nativeCount: 0,
    injectedCount: 0,
  };

  // =========================================================================
  // Engine 1: Native Feature Switch Override (Zero extra requests, 100% X UI)
  // =========================================================================
  function shouldUseNativeSwitch(cfg) {
    return cfg.enabled && cfg.mode === 'native';
  }

  function patchInitialState(state) {
    if (!shouldUseNativeSwitch(config)) return;
    if (!state || typeof state !== 'object') return;
    const fs = state.featureSwitch;
    if (!fs || typeof fs !== 'object') return;

    let patched = false;
    const targets = [fs.user && fs.user.config, fs.defaultConfig];
    for (const target of targets) {
      if (target && typeof target === 'object') {
        const existing = target.responsive_web_grok_replaces_view_count_enabled;
        target.responsive_web_grok_replaces_view_count_enabled =
          existing && typeof existing === 'object'
            ? { ...existing, value: false }
            : { value: false };
        patched = true;
      }
    }

    if (patched) {
      initialNativeSwitchApplied = true;
      runtimeStats.nativePatched = true;
      runtimeStats.activeEngine = 'native';
    }
  }

  function unwrapPageObject(obj) {
    return obj && obj.wrappedJSObject ? obj.wrappedJSObject : obj;
  }

  function getPageWindow() {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
      return unsafeWindow;
    }
    return unwrapPageObject(window);
  }

  function installInitialStateHook() {
    const pageWindow = getPageWindow();
    if (pageWindow.__INITIAL_STATE__ && typeof pageWindow.__INITIAL_STATE__ === 'object') {
      patchInitialState(pageWindow.__INITIAL_STATE__);
      return;
    }

    let internalValue;
    try {
      Object.defineProperty(pageWindow, '__INITIAL_STATE__', {
        configurable: true,
        enumerable: true,
        get() {
          return internalValue;
        },
        set(val) {
          if (val && typeof val === 'object') {
            patchInitialState(val);
          }
          internalValue = val;
        },
      });
    } catch {
      // If property is non-configurable in an unusual environment, fallback engine handles it
    }
  }

  installInitialStateHook();

  // =========================================================================
  // Shared Local React Fiber Reader (Zero network requests, 100% X data)
  // =========================================================================
  function getReactFiber(el) {
    if (!el) return null;
    const target = unwrapPageObject(el);
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
        return target[k];
      }
    }
    return null;
  }

  function extractTweetInfo(article, group) {
    const articleFiber = getReactFiber(article);
    if (!articleFiber) return null;

    let cur = articleFiber;
    let tweet = null;
    let isFocal = false;

    for (let i = 0; i < 36 && cur; i++) {
      const props = cur.memoizedProps;
      if (props && typeof props === 'object') {
        if (props.isFocalTweet === true || props.isFocal === true) {
          isFocal = true;
        }
        if (!tweet && props.tweet && typeof props.tweet === 'object') {
          const t = props.tweet;
          if ('views' in t || 'id_str' in t || 'rest_id' in t) {
            tweet = t;
          }
        }
      }
      cur = cur.return;
    }

    if (!tweet) return null;

    let liveViewCount = null;
    let liveViewState = null;
    let routerHistory = null;

    if (group) {
      let gCur = getReactFiber(group);
      for (let i = 0; i < 14 && gCur; i++) {
        const gp = gCur.memoizedProps;
        if (gp && typeof gp === 'object') {
          if (gp.isFocalTweet === true) {
            isFocal = true;
          }
          if (!routerHistory && gp.history && typeof gp.history.push === 'function') {
            routerHistory = gp.history;
          }
          if (gp.liveCounts && typeof gp.liveCounts === 'object') {
            if (typeof gp.liveCounts.viewCount === 'number') {
              liveViewCount = gp.liveCounts.viewCount;
            }
            if (gp.liveCounts.viewCountState) {
              liveViewState = gp.liveCounts.viewCountState;
            }
          }
        }
        gCur = gCur.return;
      }
    }

    const originalTweet = tweet.retweeted_status || tweet;
    const viewsObj = originalTweet.views || tweet.views || null;

    const id = String(
      originalTweet.id_str || originalTweet.rest_id || tweet.id_str || tweet.rest_id || ''
    );
    const screenName = originalTweet.user?.screen_name || tweet.user?.screen_name || '';
    let permalink = originalTweet.permalink || '';
    if (!permalink && screenName && id) {
      permalink = `/${screenName}/status/${id}`;
    }

    let count = null;
    if (typeof liveViewCount === 'number' && Number.isFinite(liveViewCount)) {
      count = liveViewCount;
    } else if (viewsObj && viewsObj.count !== undefined && viewsObj.count !== null) {
      const parsed = Number(viewsObj.count);
      if (Number.isFinite(parsed)) count = parsed;
    }

    const state =
      liveViewState ||
      viewsObj?.state ||
      (count !== null ? 'EnabledWithCount' : 'Disabled');

    return {
      id,
      permalink,
      count,
      state,
      isFocal,
      routerHistory,
    };
  }

  // =========================================================================
  // Locale-Aware Number Formatting (100% aligned with X's display style)
  // =========================================================================
  function getPageLang() {
    return (document.documentElement.lang || navigator.language || 'en').toLowerCase();
  }

  function formatExactNumber(count) {
    if (count === null || count === undefined) return '';
    return Number(count).toLocaleString('en-US');
  }

  function formatCompactNumber(count) {
    if (count === null || count === undefined) return '';
    const n = Number(count);
    if (!Number.isFinite(n)) return '';

    const lang = getPageLang();

    if (lang.startsWith('zh')) {
      const isTraditional =
        lang.includes('hant') || lang.includes('tw') || lang.includes('hk') || lang.includes('mo');
      const unitWan = isTraditional ? '萬' : '万';
      const unitYi = isTraditional ? '億' : '亿';

      if (n < 10000) return n.toLocaleString('en-US');
      if (n < 100000) {
        const val = Math.floor(n / 1000) / 10;
        return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}${unitWan}`;
      }
      if (n < 100000000) {
        return `${Math.floor(n / 10000).toLocaleString('en-US')}${unitWan}`;
      }
      if (n < 1000000000) {
        const val = Math.floor(n / 10000000) / 10;
        return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}${unitYi}`;
      }
      return `${Math.floor(n / 100000000).toLocaleString('en-US')}${unitYi}`;
    }

    if (lang.startsWith('ja')) {
      if (n < 10000) return n.toLocaleString('en-US');
      if (n < 100000) {
        const val = Math.floor(n / 1000) / 10;
        return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}万`;
      }
      if (n < 100000000) {
        return `${Math.floor(n / 10000).toLocaleString('en-US')}万`;
      }
      const val = Math.floor(n / 10000000) / 10;
      return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}億`;
    }

    if (lang.startsWith('ko')) {
      if (n < 10000) return n.toLocaleString('en-US');
      if (n < 100000) {
        const val = Math.floor(n / 1000) / 10;
        return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}만`;
      }
      if (n < 100000000) {
        return `${Math.floor(n / 10000).toLocaleString('en-US')}만`;
      }
      const val = Math.floor(n / 10000000) / 10;
      return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}억`;
    }

    // English & default X compact formatting
    if (n < 1000) return String(n);
    if (n < 10000) return n.toLocaleString('en-US');
    if (n < 1000000) {
      const val = Math.floor(n / 100) / 10;
      return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}K`;
    }
    if (n < 1000000000) {
      const val = Math.floor(n / 100000) / 10;
      return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}M`;
    }
    const val = Math.floor(n / 100000000) / 10;
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}B`;
  }

  function formatDisplayCount(count, exact) {
    if (count === null || count === undefined) return '';
    return exact ? formatExactNumber(count) : formatCompactNumber(count);
  }

  function buildAriaLabel(count) {
    const lang = getPageLang();
    const formatted = count !== null ? formatExactNumber(count) : '';
    if (lang.startsWith('zh')) {
      return formatted ? `${formatted} 次查看。查看帖子分析` : '查看帖子分析';
    }
    return formatted ? `${formatted} views. View post analytics` : 'View post analytics';
  }

  // =========================================================================
  // Styles for Fallback / Coexist Mode (100% native X hover & layout fidelity)
  // =========================================================================
  function ensureStylesInjected() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      [${WRAPPER_ATTR}="1"] {
        display: flex;
        align-items: stretch;
        justify-content: flex-start;
        flex: 1 1 0%;
        min-width: 0;
      }
      [${LINK_ATTR}="1"] {
        display: flex;
        align-items: stretch;
        text-decoration: none;
        cursor: pointer;
        outline: none;
        user-select: none;
        -webkit-user-select: none;
        transition: color 0.2s ease;
        min-height: 20px;
      }
      [${LINK_ATTR}="1"][data-faded="1"] {
        opacity: 0.4;
        cursor: default;
        pointer-events: none;
      }
      [${LINK_ATTR}="1"] .yupi-xv-inner {
        display: flex;
        align-items: center;
        color: inherit;
        font-family: TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 15px;
        line-height: 20px;
        font-weight: 400;
        white-space: nowrap;
      }
      [${LINK_ATTR}="1"] .yupi-xv-icon-wrap {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 18.75px;
        height: 18.75px;
        flex-shrink: 0;
      }
      [${LINK_ATTR}="1"] .yupi-xv-halo {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        right: 0;
        margin: -8px;
        border-radius: 9999px;
        background-color: transparent;
        transition: background-color 0.2s ease;
        pointer-events: none;
      }
      [${LINK_ATTR}="1"] svg {
        width: 18.75px;
        height: 18.75px;
        fill: currentColor;
        display: block;
        flex-shrink: 0;
      }
      [${LINK_ATTR}="1"] .yupi-xv-count {
        display: inline-flex;
        align-items: center;
        padding-left: 4px;
        padding-right: 4px;
        font-size: 13px;
        line-height: 16px;
        font-weight: 400;
        font-family: inherit;
      }
      [${LINK_ATTR}="1"] .yupi-xv-count:empty {
        display: none;
      }
      [${LINK_ATTR}="1"]:hover,
      [${LINK_ATTR}="1"]:focus-visible {
        color: rgb(29, 155, 240) !important;
      }
      [${LINK_ATTR}="1"]:hover .yupi-xv-halo,
      [${LINK_ATTR}="1"]:focus-visible .yupi-xv-halo {
        background-color: rgba(29, 155, 240, 0.1);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // =========================================================================
  // Engine 2: Native Exact-Count Sync + Coexist/Fallback DOM Injector
  // =========================================================================
  function getReferenceButtonStyle(group) {
    const refBtn =
      group.querySelector('[data-testid="reply"] > div') ||
      group.querySelector('[data-testid="retweet"] > div') ||
      group.querySelector('[data-testid="like"] > div') ||
      group.querySelector('button > div');
    let color = 'rgb(83, 100, 113)';
    let fontFamily = '';
    if (refBtn) {
      if (refBtn.style && refBtn.style.color) {
        color = refBtn.style.color;
      } else {
        try {
          color = window.getComputedStyle(refBtn).color || color;
        } catch {
          // ignore
        }
      }
      try {
        fontFamily = window.getComputedStyle(refBtn).fontFamily || '';
      } catch {
        // ignore
      }
    }
    return { color, fontFamily };
  }

  function findLeafTextSpan(analyticsAnchor) {
    const container =
      analyticsAnchor.querySelector('[data-testid="app-text-transition-container"]') ||
      analyticsAnchor;
    const spans = container.querySelectorAll('span');
    for (let i = spans.length - 1; i >= 0; i--) {
      const sp = spans[i];
      if (sp.children.length === 0 && sp.textContent && sp.textContent.trim() !== '') {
        return sp;
      }
    }
    return null;
  }

  function syncNativeAnalyticsExactCount(nativeAnchor, info) {
    const leaf = findLeafTextSpan(nativeAnchor);
    if (!leaf) return;

    if (config.exactCount && info.count !== null) {
      if (!originalNativeTextMap.has(leaf)) {
        originalNativeTextMap.set(leaf, leaf.textContent);
      }
      const exactStr = formatExactNumber(info.count);
      if (leaf.textContent !== exactStr) {
        leaf.textContent = exactStr;
      }
    } else if (!config.exactCount && originalNativeTextMap.has(leaf)) {
      const orig = originalNativeTextMap.get(leaf);
      if (leaf.textContent !== orig) {
        leaf.textContent = orig;
      }
      originalNativeTextMap.delete(leaf);
    }
  }

  function createInjectedWrapper(group) {
    ensureStylesInjected();

    const wrapper = document.createElement('div');
    wrapper.setAttribute(WRAPPER_ATTR, '1');

    // Mirror X's reply wrapper classes if available so flex distribution is exact
    const firstChild = group.children[0];
    if (firstChild && firstChild.className) {
      wrapper.className = firstChild.className;
    }

    const link = document.createElement('a');
    link.setAttribute(LINK_ATTR, '1');
    link.setAttribute('role', 'link');
    link.setAttribute('dir', 'ltr');

    const inner = document.createElement('div');
    inner.className = 'yupi-xv-inner';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'yupi-xv-icon-wrap';

    const halo = document.createElement('div');
    halo.className = 'yupi-xv-halo';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const g = document.createElementNS(svgNS, 'g');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', ANALYTICS_SVG_PATH);
    g.appendChild(path);
    svg.appendChild(g);

    iconWrap.appendChild(halo);
    iconWrap.appendChild(svg);

    const countSpan = document.createElement('span');
    countSpan.className = 'yupi-xv-count';

    inner.appendChild(iconWrap);
    inner.appendChild(countSpan);
    link.appendChild(inner);
    wrapper.appendChild(link);

    // Handle click via X's own SPA router history when possible (opens native analytics modal cleanly)
    link.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetPath = link.dataset.analyticsPath;
      const historyObj = link.__yupiRouterHistory;
      if (targetPath && historyObj && typeof historyObj.push === 'function') {
        e.preventDefault();
        historyObj.push(targetPath);
      }
    });

    return wrapper;
  }

  function updateInjectedWrapper(wrapper, group, info) {
    const link = wrapper.querySelector(`[${LINK_ATTR}="1"]`);
    const inner = wrapper.querySelector('.yupi-xv-inner');
    const countSpan = wrapper.querySelector('.yupi-xv-count');
    if (!link || !countSpan) return;

    const refStyle = getReferenceButtonStyle(group);
    if (link.style.color !== refStyle.color) {
      link.style.color = refStyle.color;
    }
    if (inner && refStyle.fontFamily && inner.style.fontFamily !== refStyle.fontFamily) {
      inner.style.fontFamily = refStyle.fontFamily;
    }

    const isDisabled = info.state === 'Disabled';
    const showCount = info.state === 'EnabledWithCount' && info.count !== null;
    const displayText = showCount ? formatDisplayCount(info.count, config.exactCount) : '';
    const analyticsPath = info.permalink ? `${info.permalink}/analytics` : '';

    wrapper.dataset.tweetId = info.id;
    link.dataset.analyticsPath = analyticsPath;
    link.dataset.faded = isDisabled ? '1' : '0';
    link.__yupiRouterHistory = info.routerHistory || null;

    if (analyticsPath && !isDisabled) {
      if (link.getAttribute('href') !== analyticsPath) {
        link.setAttribute('href', analyticsPath);
      }
    } else {
      link.removeAttribute('href');
    }

    const label = buildAriaLabel(showCount ? info.count : null);
    if (link.getAttribute('aria-label') !== label) {
      link.setAttribute('aria-label', label);
    }

    if (countSpan.textContent !== displayText) {
      countSpan.textContent = displayText;
    }

    if (showCount) {
      const exactTitle = `${formatExactNumber(info.count)} ${
        getPageLang().startsWith('zh') ? '次查看' : 'views'
      }`;
      if (link.getAttribute('title') !== exactTitle) {
        link.setAttribute('title', exactTitle);
      }
    } else {
      link.removeAttribute('title');
    }
  }

  function insertAfterLikeSlot(group, wrapper) {
    // Standard timeline order: [0:reply, 1:retweet, 2:like, 3:(grok/bookmark), ...]
    // Find the like/unlike container so we always insert right after it
    const children = Array.from(group.children);
    let insertBeforeNode = null;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.querySelector('[data-testid="like"], [data-testid="unlike"]')) {
        insertBeforeNode = children[i + 1] || null;
        break;
      }
    }
    if (!insertBeforeNode && children.length >= 3) {
      insertBeforeNode = children[3] || null;
    }
    group.insertBefore(wrapper, insertBeforeNode);
  }

  function removeAllInjected() {
    const nodes = document.querySelectorAll(`[${WRAPPER_ATTR}="1"]`);
    nodes.forEach((n) => n.remove());
  }

  function isFocalTweetByDom(article, group) {
    // Focal tweet on /status/<id> page has an analytics link outside [role="group"] near <time>
    const allAnalytics = article.querySelectorAll('a[href$="/analytics"]');
    for (let i = 0; i < allAnalytics.length; i++) {
      const a = allAnalytics[i];
      if (!group.contains(a)) {
        return true;
      }
    }
    return false;
  }

  function findNativeAnalyticsEl(group) {
    const nativeAnchor = group.querySelector(`a[href$="/analytics"]:not([${LINK_ATTR}="1"])`);
    if (nativeAnchor) return nativeAnchor;

    // On disabled/faded tweets (e.g. pre-2022), X renders ActionAnalytics without an <a> link
    const paths = group.querySelectorAll('svg path[d^="M8.75 21V3h2v18h-2z"]');
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      if (!p.closest(`[${WRAPPER_ATTR}="1"]`)) {
        return p.closest('button, a, div[role="button"]') || p.closest('svg');
      }
    }
    return null;
  }

  function processArticles() {
    if (!config.enabled) {
      removeAllInjected();
      runtimeStats.activeEngine = 'disabled';
      runtimeStats.nativeCount = 0;
      runtimeStats.injectedCount = 0;
      return;
    }

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    let nativeCount = 0;
    let injectedCount = 0;

    for (let i = 0; i < articles.length; i++) {
      const article = articles[i];
      const group = article.querySelector('[role="group"]');
      if (!group) continue;

      const info = extractTweetInfo(article, group);
      if (!info) continue;

      // Never inject duplicate view counts into the main focal tweet on detail pages
      if (info.isFocal || isFocalTweetByDom(article, group)) {
        const stale = group.querySelector(`[${WRAPPER_ATTR}="1"]`);
        if (stale) stale.remove();
        continue;
      }

      const nativeEl = findNativeAnalyticsEl(group);
      const existingInjected = group.querySelector(`[${WRAPPER_ATTR}="1"]`);

      if (nativeEl) {
        // Native X ActionAnalytics component is rendering!
        if (existingInjected) existingInjected.remove();
        if (nativeEl.tagName === 'A') {
          syncNativeAnalyticsExactCount(nativeEl, info);
        }
        nativeCount++;
      } else {
        // Either coexist mode, unrefreshed tab, or future fallback if X removes the switch
        let wrapper = existingInjected;
        if (!wrapper) {
          wrapper = createInjectedWrapper(group);
          insertAfterLikeSlot(group, wrapper);
        }
        updateInjectedWrapper(wrapper, group, info);
        injectedCount++;
      }
    }

    runtimeStats.nativeCount = nativeCount;
    runtimeStats.injectedCount = injectedCount;

    if (nativeCount > 0) {
      runtimeStats.activeEngine = 'native';
    } else if (injectedCount > 0) {
      runtimeStats.activeEngine = config.mode === 'coexist' ? 'coexist' : 'fallback';
    } else {
      runtimeStats.activeEngine = initialNativeSwitchApplied ? 'native' : config.mode;
    }
  }

  // Throttled MutationObserver for smooth scrolling with zero jank
  let scheduled = false;
  function scheduleProcess() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      processArticles();
    });
  }

  function startObserver() {
    if (!document.body) {
      window.addEventListener('DOMContentLoaded', startObserver, { once: true });
      return;
    }
    const observer = new MutationObserver(() => {
      scheduleProcess();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
    // Lightweight sync so real-time live_pipeline viewCount updates also reflect in coexist mode
    window.setInterval(() => {
      if (!document.hidden && config.enabled) {
        scheduleProcess();
      }
    }, 3000);
    scheduleProcess();
  }

  startObserver();

  // =========================================================================
  // Bridge Communication with ISOLATED Content Script & Popup
  // =========================================================================
  window.addEventListener(EVENT_CONFIG_UPDATE, (event) => {
    let next = event && event.detail;
    if (typeof next === 'string') {
      try {
        next = JSON.parse(next);
      } catch {
        return;
      }
    }
    if (!next || typeof next !== 'object') return;
    config = normalizeConfig({ ...config, ...next, configVersion: CONFIG_VERSION });
    scheduleProcess();
  });

  window.addEventListener(EVENT_STATUS_REQ, () => {
    processArticles();
    window.dispatchEvent(
      new CustomEvent(EVENT_STATUS_RES, {
        detail: JSON.stringify({
          config,
          stats: { ...runtimeStats },
          initialNativeSwitchApplied,
        }),
      })
    );
  });
})();
