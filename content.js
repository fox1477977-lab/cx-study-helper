/**
 * 学习通助手 · content script（Vanilla JS，无第三方依赖）
 *
 * 行为：
 *  1. 所有 *.chaoxing.com 页面与同源 iframe：视频首次可播时自动播放（unmute 失败则静音）；
 *     播放结束后通知顶层。
 *  2. 关闭「自动下一视频」或处于弹题状态时不抢播；正常 1x 播放，不修改 playbackRate。
 *  3. 鼠标离开视频区域等导致平台暂停时，短暂延迟后尝试恢复播放（最多重试 6 次）。
 *  4. 顶层课程页：右下角悬浮面板（上一节 / 下一节 / 下一视频）；视频播完自动切到下一个
 *     Video Watching 小节，中间练习默认跳过。可在面板上关闭自动切换。
 *
 * 兼容性：依赖学习通课程页的目录结构（#coursetree 下的 .posCatalog_name / cur<chapterId> 节点）
 *          与视频标题包含 "Video Watching"。平台改版后可能需要调整 CONFIG.selectors。
 */
(() => {
    'use strict';

    const CONFIG = {
        // localStorage 键：'0' 表示关闭自动下一视频（默认开启）
        storageKey: 'cxStudyHelperAutoNext',
        selectors: {
            catalog: '#coursetree',
            catalogNode: '[id^="cur"]',
            catalogName: '.posCatalog_name',
            activeNode: '.posCatalog_active',
            quiz: '[class*="videoquiz"], .tkTopic, .ans-videoquiz, .vjs-quiz',
        },
        videoTitlePattern: /video\s*watching|视频/i,
        endedDebounceMs: 3000,      // 忽略 3 秒内重复的 ended 通知
        autoNextDelayMs: 1500,      // 视频结束后等待平台上报进度再切下一节
        resumeDelayMs: 600,         // 检测到暂停后多久尝试恢复
        resumeRetries: 6,           // 暂停后恢复的最大重试次数
        resumeRetryIntervalMs: 1500,
        startupRetries: 40,         // 首次自动播放最多重试次数（约 60 秒）
        startupIntervalMs: 1500,
        scanIntervalMs: 3000,       // 定期扫描新出现的 <video>
        bindEndedIntervalMs: 3000,  // 顶层定期给同源 iframe 里的 video 补挂 ended 监听
        panelRefreshMs: 2000,
    };

    const MSG_SOURCE = 'cx-study-helper';
    const IS_TOP = (() => {
        try { return window.top === window; } catch (e) { return false; }
    })();

    /* ===================== 公共小工具 ===================== */

    function isAutoEnabled() {
        try {
            return localStorage.getItem(CONFIG.storageKey) !== '0';
        } catch (e) {
            return true;
        }
    }

    function clean(text) {
        return (text || '').replace(/\s+/g, ' ').trim();
    }

    /* ===================== 视频（所有 frame） ===================== */

    const hooked = new WeakSet();

    /** 视频内弹题显示时不抢播 */
    function isQuizShowing() {
        try {
            const els = document.querySelectorAll(CONFIG.selectors.quiz);
            for (const el of els) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 10 && rect.height > 10) {
                    const style = getComputedStyle(el);
                    if (style.display !== 'none' && style.visibility !== 'hidden') return true;
                }
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    /** 仅当视频处于暂停状态时尝试播放；不修改倍速 */
    function tryStart(video) {
        if (!video || video.ended || !video.paused) return;
        try {
            const promise = video.play();
            if (promise && promise.catch) {
                promise.catch(() => {
                    try {
                        video.muted = true;
                        const retry = video.play();
                        if (retry && retry.catch) retry.catch(() => {});
                    } catch (e) { /* ignore */ }
                });
            }
        } catch (e) { /* ignore */ }
    }

    function hookVideo(video) {
        if (!video || hooked.has(video)) return;
        hooked.add(video);

        const state = { started: false, tries: 0 };
        video.addEventListener('playing', () => { state.started = true; }, true);
        video.addEventListener('ended', notifyEnded, true);

        const startIfNeeded = () => {
            if (state.started) return;
            if (video.ended) { notifyEnded(); return; }
            tryStart(video);
        };
        ['loadedmetadata', 'canplay', 'playing'].forEach((ev) => {
            video.addEventListener(ev, startIfNeeded, true);
        });
        startIfNeeded();

        // 鼠标离开视频区域 / 窗口失焦时学习通会暂停：在 1x 下自动恢复，弹题期间不抢播
        const resumeIfNeeded = (left) => {
            if (video.ended || !video.paused) return;
            if (!isAutoEnabled() || isQuizShowing()) return;
            tryStart(video);
            if (left > 0) {
                setTimeout(() => {
                    if (video.paused && !video.ended) resumeIfNeeded(left - 1);
                }, CONFIG.resumeRetryIntervalMs);
            }
        };
        video.addEventListener('pause', () => {
            if (!video.ended) setTimeout(() => resumeIfNeeded(CONFIG.resumeRetries), CONFIG.resumeDelayMs);
        }, true);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) setTimeout(() => resumeIfNeeded(4), 500);
        });
        window.addEventListener('focus', () => setTimeout(() => resumeIfNeeded(4), 500));

        // 首次自动播放的重试窗口（开始播放后停止，不再打扰）
        const timer = setInterval(() => {
            if (state.started) { clearInterval(timer); return; }
            if (video.ended) { clearInterval(timer); notifyEnded(); return; }
            if (++state.tries > CONFIG.startupRetries) { clearInterval(timer); return; }
            tryStart(video);
        }, CONFIG.startupIntervalMs);
    }

    function scanVideos(root) {
        if (!root) return;
        const type = root.nodeType;
        if (type !== 1 && type !== 9 && type !== 11) return;
        if (root.tagName === 'VIDEO') hookVideo(root);
        if (root.querySelectorAll) root.querySelectorAll('video').forEach(hookVideo);
    }

    function notifyEnded() {
        try {
            if (IS_TOP) {
                window.dispatchEvent(new CustomEvent(MSG_SOURCE + '-ended'));
            } else {
                window.top.postMessage({ source: MSG_SOURCE, type: 'ended' }, '*');
            }
        } catch (e) { /* ignore */ }
    }

    scanVideos(document);
    try {
        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType === 1) scanVideos(node);
                }
            }
        });
        if (document.documentElement) {
            observer.observe(document.documentElement, { childList: true, subtree: true });
        }
    } catch (e) { /* ignore */ }
    setInterval(() => scanVideos(document), CONFIG.scanIntervalMs);

    // 非顶层 frame 只负责视频本身，不创建界面
    if (!IS_TOP) return;

    /* ===================== 顶层：课程目录 ===================== */

    function getChapterId() {
        try { return new URLSearchParams(location.search).get('chapterId'); } catch (e) { return null; }
    }

    /** 返回目录中所有可点击的小节节点（按 DOM 顺序） */
    function getNodes() {
        const root = document.querySelector(CONFIG.selectors.catalog);
        if (!root) return [];
        const list = [];
        root.querySelectorAll(CONFIG.selectors.catalogNode).forEach((el) => {
            if (!/^cur\d+$/.test(el.id || '')) return;
            const span = el.querySelector(CONFIG.selectors.catalogName);
            if (!span) return;
            const title = clean(span.getAttribute('title') || span.textContent);
            list.push({ el, span, chapterId: el.id.slice(3), title });
        });
        return list;
    }

    function currentIndex(nodes) {
        const cid = getChapterId();
        if (cid) {
            const byUrl = nodes.findIndex((n) => n.chapterId === cid);
            if (byUrl >= 0) return byUrl;
        }
        return nodes.findIndex((n) =>
            n.el.classList.contains('posCatalog_active') ||
            n.el.querySelector(CONFIG.selectors.activeNode));
    }

    function isVideoTitle(title) {
        return CONFIG.videoTitlePattern.test(title || '');
    }

    function goToNode(target) {
        if (!target) return false;
        try { target.span.click(); return true; } catch (e) { return false; }
    }

    function goRelative(delta) {
        const nodes = getNodes();
        if (!nodes.length) { toast('未识别到课程目录（#coursetree）'); return; }
        const idx = currentIndex(nodes);
        if (idx < 0) { toast('未定位到当前小节'); return; }
        const target = nodes[idx + delta];
        if (!target) { toast(delta > 0 ? '已经是最后一节' : '已经是第一节'); return; }
        toast((delta > 0 ? '下一节：' : '上一节：') + target.title, 1500);
        goToNode(target);
    }

    function goNextVideo() {
        const nodes = getNodes();
        if (!nodes.length) { toast('未识别到课程目录（#coursetree）'); return; }
        const idx = currentIndex(nodes);
        if (idx < 0) { toast('未定位到当前小节'); return; }
        const target = nodes.slice(idx + 1).find((n) => isVideoTitle(n.title));
        if (!target) { toast('后面没有 Video Watching 视频了'); return; }
        toast('下一视频：' + target.title, 1800);
        goToNode(target);
    }

    /* ===================== 顶层：播放结束 → 下一视频 ===================== */

    let autoNext = isAutoEnabled();
    let lastEndedAt = 0;

    function onVideoEnded() {
        const now = Date.now();
        if (now - lastEndedAt < CONFIG.endedDebounceMs) return;
        lastEndedAt = now;
        if (!autoNext) return;

        setTimeout(() => {
            const nodes = getNodes();
            if (!nodes.length) return;
            const idx = currentIndex(nodes);
            if (idx < 0) return;
            if (!nodes[idx + 1]) { toast('本节之后没有内容了'); return; }

            const nextVideo = nodes.slice(idx + 1).find((n) => isVideoTitle(n.title));
            if (!nextVideo) { toast('后面没有 Video Watching 视频了，已停止'); return; }

            toast('自动切换到下一视频：' + nextVideo.title + '（练习已跳过）', 2200);
            goToNode(nextVideo);
        }, CONFIG.autoNextDelayMs);
    }

    window.addEventListener(MSG_SOURCE + '-ended', onVideoEnded);
    window.addEventListener('message', (event) => {
        if (event.data && event.data.source === MSG_SOURCE && event.data.type === 'ended') {
            onVideoEnded();
        }
    });

    // 兜底：从顶层访问同源 iframe 给 <video> 挂 ended 监听（只挂监听，不改播放状态）
    const topHooked = new WeakSet();
    function bindEndedAcrossFrames() {
        const walk = (win, depth) => {
            if (depth > 5) return;
            try {
                const doc = win.document;
                doc.querySelectorAll('video').forEach((v) => {
                    if (topHooked.has(v)) return;
                    topHooked.add(v);
                    v.addEventListener('ended', onVideoEnded, true);
                });
                doc.querySelectorAll('iframe').forEach((frame) => {
                    try { walk(frame.contentWindow, depth + 1); } catch (e) { /* cross-origin */ }
                });
            } catch (e) { /* ignore */ }
        };
        walk(window, 0);
    }
    setInterval(bindEndedAcrossFrames, CONFIG.bindEndedIntervalMs);
    bindEndedAcrossFrames();

    /* ===================== 顶层：悬浮面板 ===================== */

    function toast(message, duration) {
        let el = document.getElementById('cx-study-helper-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-study-helper-toast';
            el.style.cssText = 'position:fixed;left:50%;bottom:200px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:8px 14px;border-radius:6px;font-size:13px;z-index:2147483647;pointer-events:none;max-width:70vw;text-align:center;';
            document.body.appendChild(el);
        }
        el.textContent = message;
        el.style.display = 'block';
        clearTimeout(el._timer);
        el._timer = setTimeout(() => { el.style.display = 'none'; }, duration || 2500);
    }

    function isStudyPage() {
        return /studentstudy/i.test(location.pathname) || !!document.querySelector(CONFIG.selectors.catalog);
    }

    function buildPanel() {
        if (document.getElementById('cx-study-helper-panel')) return;
        if (!isStudyPage()) return;

        const panel = document.createElement('div');
        panel.id = 'cx-study-helper-panel';
        panel.style.cssText = 'position:fixed;right:16px;bottom:96px;z-index:2147483647;background:#fff;border:1px solid #d0d7de;border-radius:10px;padding:10px 12px;font:13px/1.5 "Microsoft YaHei",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.18);color:#222;min-width:170px;';
        panel.innerHTML =
            '<div style="font-weight:600;margin-bottom:6px;">学习通助手（原生 1x）</div>' +
            '<div style="display:flex;gap:6px;">' +
            '<button data-cx-act="prev" style="flex:1;padding:4px 6px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:6px;cursor:pointer;">上一节</button>' +
            '<button data-cx-act="next" style="flex:1;padding:4px 6px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:6px;cursor:pointer;">下一节</button>' +
            '</div>' +
            '<button data-cx-act="nextVideo" style="width:100%;margin-top:6px;padding:5px 8px;border:1px solid #93c5fd;background:#dbeafe;color:#1d4ed8;border-radius:6px;cursor:pointer;font-weight:600;">下一视频 ▶（跳过练习）</button>' +
            '<label style="display:flex;align-items:center;gap:5px;margin-top:7px;font-size:12px;color:#555;cursor:pointer;">' +
            '<input type="checkbox" data-cx-act="auto" style="margin:0;">视频播完自动下一视频</label>' +
            '<div data-cx-role="status" style="margin-top:5px;font-size:11px;color:#888;"></div>';
        document.body.appendChild(panel);

        panel.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-cx-act]');
            if (!button) return;
            if (button.dataset.cxAct === 'next') goRelative(1);
            else if (button.dataset.cxAct === 'prev') goRelative(-1);
            else if (button.dataset.cxAct === 'nextVideo') goNextVideo();
        });

        const checkbox = panel.querySelector('input[data-cx-act="auto"]');
        checkbox.checked = autoNext;
        checkbox.addEventListener('change', () => {
            autoNext = checkbox.checked;
            try { localStorage.setItem(CONFIG.storageKey, autoNext ? '1' : '0'); } catch (e) { /* ignore */ }
            toast(autoNext ? '已开启：视频播完自动下一视频（自动跳过练习）' : '已关闭自动下一视频');
        });

        const statusEl = panel.querySelector('[data-cx-role="status"]');
        const refresh = () => {
            const nodes = getNodes();
            const idx = currentIndex(nodes);
            if (nodes.length && idx >= 0) {
                const cur = nodes[idx];
                const next = nodes[idx + 1];
                statusEl.textContent = '当前：' + cur.title + ' · 下一节：' + (next ? next.title : '无');
            } else if (nodes.length) {
                statusEl.textContent = '目录 ' + nodes.length + ' 节 · 未匹配当前节';
            } else {
                statusEl.textContent = '未识别到目录';
            }
        };
        refresh();
        setInterval(refresh, CONFIG.panelRefreshMs);
    }

    if (document.body) buildPanel();
    else document.addEventListener('DOMContentLoaded', buildPanel, { once: true });

    // 目录为异步渲染时，稍后再尝试创建面板（最多约 30 秒）
    let tries = 0;
    const buildTimer = setInterval(() => {
        if (document.getElementById('cx-study-helper-panel')) { clearInterval(buildTimer); return; }
        if (document.body && isStudyPage()) buildPanel();
        if (++tries > 30) clearInterval(buildTimer);
    }, 1000);
})();
