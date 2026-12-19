(function () {
    'use strict';

    const RATE = 1.5;
    const MSG_SOURCE = 'cx-study-helper';
    const IS_TOP = (() => { try { return window.top === window; } catch (e) { return false; } })();

    /* ===================== 倍速强制 ===================== */
    const rateDesc = (() => {
        try { return Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate'); } catch (e) { return null; }
    })();

    function enforceRate(video) {
        if (!rateDesc || !rateDesc.set) return;
        try {
            if (Math.abs(rateDesc.get.call(video) - RATE) > 0.01) rateDesc.set.call(video, RATE);
        } catch (e) { /* ignore */ }
    }

    // 拦截播放器挂在 video/document 上的 ratechange 检测（防止“超过上限 → 暂停并重置 1x”）
    try {
        const stopRateChange = (e) => {
            if (e.target && e.target.tagName === 'VIDEO') e.stopImmediatePropagation();
        };
        document.addEventListener('ratechange', stopRateChange, true);
        window.addEventListener('ratechange', stopRateChange, true);
    } catch (e) { /* ignore */ }

    /* ===================== 通用 ===================== */
    function isAutoEnabled() {
        try { return localStorage.getItem('cxStudyHelperAutoNext') !== '0'; } catch (e) { return true; }
    }

    function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }

    function isQuizShowing() {
        try {
            const els = document.querySelectorAll('[class*="videoquiz"], .tkTopic, .ans-videoquiz, .vjs-quiz');
            for (const el of els) {
                const r = el.getBoundingClientRect();
                if (r.width > 10 && r.height > 10) {
                    const cs = getComputedStyle(el);
                    if (cs.display !== 'none' && cs.visibility !== 'hidden') return true;
                }
            }
        } catch (e) {}
        return false;
    }

    /* ===================== 视频（所有 frame） ===================== */
    const hooked = new WeakSet();

    function tryStart(video) {
        if (!video || video.ended || !video.paused) return;
        try {
            const p = video.play();
            if (p && p.catch) {
                p.catch(() => {
                    try {
                        video.muted = true;
                        const p2 = video.play();
                        if (p2 && p2.catch) p2.catch(() => {});
                    } catch (e) {}
                });
            }
        } catch (e) {}
    }

    function hookVideo(video) {
        if (!video || hooked.has(video)) return;
        hooked.add(video);

        // 实例级覆盖：播放器无论把 playbackRate 设成多少，最终都落到 RATE
        try {
            if (rateDesc && rateDesc.set) {
                Object.defineProperty(video, 'playbackRate', {
                    configurable: true,
                    get() { return rateDesc.get.call(this); },
                    set(_v) { rateDesc.set.call(this, RATE); }
                });
            }
        } catch (e) {}
        enforceRate(video);

        const state = { started: false, tries: 0 };
        video.addEventListener('playing', () => { state.started = true; }, true);
        ['playing', 'play', 'timeupdate', 'loadedmetadata', 'canplay'].forEach((ev) => {
            video.addEventListener(ev, () => enforceRate(video), true);
        });
        video.addEventListener('ended', notifyEnded, true);

        const startIfNeeded = () => {
            if (video.ended) { notifyEnded(); return; }
            tryStart(video);
        };
        ['loadedmetadata', 'canplay', 'playing'].forEach((ev) => {
            video.addEventListener(ev, startIfNeeded, true);
        });
        startIfNeeded();

        // 倍速守护：防止播放器把倍速改回去
        const rateTimer = setInterval(() => enforceRate(video), 800);

        // 鼠标离开/失焦导致暂停时自动恢复（有弹题时不抢播）
        const resumeIfNeeded = (left) => {
            if (video.ended || !video.paused) return;
            if (!isAutoEnabled() || isQuizShowing()) return;
            enforceRate(video);
            tryStart(video);
            if (left > 0) setTimeout(() => { if (video.paused && !video.ended) resumeIfNeeded(left - 1); }, 1500);
        };
        video.addEventListener('pause', () => { if (!video.ended) setTimeout(() => resumeIfNeeded(20), 600); }, true);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(() => resumeIfNeeded(5), 500); });
        window.addEventListener('focus', () => setTimeout(() => resumeIfNeeded(5), 500));

        // 启动阶段重试（约 60 秒）
        const timer = setInterval(() => {
            if (state.started) { clearInterval(timer); return; }
            if (video.ended) { clearInterval(timer); notifyEnded(); return; }
            if (++state.tries > 40) { clearInterval(timer); return; }
            enforceRate(video);
            tryStart(video);
        }, 1500);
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
            if (IS_TOP) window.dispatchEvent(new CustomEvent(MSG_SOURCE + '-ended'));
            else window.top.postMessage({ source: MSG_SOURCE, type: 'ended' }, '*');
        } catch (e) {}
    }

    scanVideos(document);
    try {
        const observer = new MutationObserver((muts) => {
            for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scanVideos(n);
        });
        if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
    setInterval(() => scanVideos(document), 2000);

    if (!IS_TOP) return;

    /* ===================== 顶层：课程目录 ===================== */
    function getChapterId() {
        try { return new URLSearchParams(location.search).get('chapterId'); } catch (e) { return null; }
    }

    function getNodes() {
        const root = document.querySelector('#coursetree');
        if (!root) return [];
        const list = [];
        root.querySelectorAll('[id^="cur"]').forEach((el) => {
            if (!/^cur\d+$/.test(el.id || '')) return;
            const span = el.querySelector('.posCatalog_name');
            if (!span) return;
            const title = clean(span.getAttribute('title') || span.textContent);
            list.push({ el, span, chapterId: el.id.slice(3), title });
        });
        return list;
    }

    function currentIndex(nodes) {
        const cid = getChapterId();
        if (cid) {
            const i = nodes.findIndex((n) => n.chapterId === cid);
            if (i >= 0) return i;
        }
        return nodes.findIndex((n) => n.el.classList.contains('posCatalog_active') || n.el.querySelector('.posCatalog_active'));
    }

    function isVideoTitle(t) { return /video\s*watching|视频/i.test(t || ''); }

    function toast(msg, ms) {
        let el = document.getElementById('cx-study-helper-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-study-helper-toast';
            el.style.cssText = 'position:fixed;left:50%;bottom:200px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:8px 14px;border-radius:6px;font-size:13px;z-index:2147483647;pointer-events:none;max-width:70vw;text-align:center;';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.style.display = 'block';
        clearTimeout(el._timer);
        el._timer = setTimeout(() => { el.style.display = 'none'; }, ms || 2500);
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

    /* ===================== 自动下一视频 ===================== */
    const AUTO_KEY = 'cxStudyHelperAutoNext';
    let autoNext = true;
    try { const v = localStorage.getItem(AUTO_KEY); if (v === '0') autoNext = false; } catch (e) {}

    let lastEndedAt = 0;
    function onVideoEnded() {
        const now = Date.now();
        if (now - lastEndedAt < 3000) return;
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
        }, 1500);
    }

    window.addEventListener(MSG_SOURCE + '-ended', onVideoEnded);
    window.addEventListener('message', (e) => {
        if (e.data && e.data.source === MSG_SOURCE && e.data.type === 'ended') onVideoEnded();
    });

    // 兜底：顶层访问同源 iframe 给视频补挂 ended 监听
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
                doc.querySelectorAll('iframe').forEach((f) => {
                    try { walk(f.contentWindow, depth + 1); } catch (e) {}
                });
            } catch (e) {}
        };
        walk(window, 0);
    }
    setInterval(bindEndedAcrossFrames, 3000);
    bindEndedAcrossFrames();

    /* ===================== 悬浮面板 ===================== */
    function isStudyPage() {
        return /studentstudy/i.test(location.pathname) || !!document.querySelector('#coursetree');
    }

    function buildPanel() {
        if (document.getElementById('cx-study-helper-panel')) return;
        if (!isStudyPage()) return;

        const panel = document.createElement('div');
        panel.id = 'cx-study-helper-panel';
        panel.style.cssText = 'position:fixed;right:16px;bottom:96px;z-index:2147483647;background:#fff;border:1px solid #d0d7de;border-radius:10px;padding:10px 12px;font:13px/1.5 "Microsoft YaHei",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.18);color:#222;min-width:170px;';
        panel.innerHTML =
            '<div style="font-weight:600;margin-bottom:6px;">学习通助手 · 1.5x</div>' +
            '<div style="display:flex;gap:6px;">' +
            '<button data-cx-act="prev" style="flex:1;padding:4px 6px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:6px;cursor:pointer;">上一节</button>' +
            '<button data-cx-act="next" style="flex:1;padding:4px 6px;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:6px;cursor:pointer;">下一节</button>' +
            '</div>' +
            '<button data-cx-act="nextVideo" style="width:100%;margin-top:6px;padding:5px 8px;border:1px solid #93c5fd;background:#dbeafe;color:#1d4ed8;border-radius:6px;cursor:pointer;font-weight:600;">下一视频 ▶（跳过练习）</button>' +
            '<label style="display:flex;align-items:center;gap:5px;margin-top:7px;font-size:12px;color:#555;cursor:pointer;">' +
            '<input type="checkbox" data-cx-act="auto" style="margin:0;">视频播完自动下一视频</label>' +
            '<div data-cx-role="status" style="margin-top:5px;font-size:11px;color:#888;"></div>';
        document.body.appendChild(panel);

        panel.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-cx-act]');
            if (!btn) return;
            if (btn.dataset.cxAct === 'next') goRelative(1);
            else if (btn.dataset.cxAct === 'prev') goRelative(-1);
            else if (btn.dataset.cxAct === 'nextVideo') goNextVideo();
        });

        const cb = panel.querySelector('input[data-cx-act="auto"]');
        cb.checked = autoNext;
        cb.addEventListener('change', () => {
            autoNext = cb.checked;
            try { localStorage.setItem(AUTO_KEY, autoNext ? '1' : '0'); } catch (e) {}
            toast(autoNext ? '已开启：视频播完自动下一视频（自动跳过练习）' : '已关闭自动下一视频');
        });

        const statusEl = panel.querySelector('[data-cx-role="status"]');
        const refresh = () => {
            const nodes = getNodes();
            const idx = currentIndex(nodes);
            if (nodes.length && idx >= 0) {
                const cur = nodes[idx], next = nodes[idx + 1];
                statusEl.textContent = '当前：' + cur.title + ' · 下一节：' + (next ? next.title : '无');
            } else if (nodes.length) {
                statusEl.textContent = '目录 ' + nodes.length + ' 节 · 未匹配当前节';
            } else {
                statusEl.textContent = '未识别到目录';
            }
        };
        refresh();
        setInterval(refresh, 2000);
    }

    if (document.body) buildPanel();
    else document.addEventListener('DOMContentLoaded', buildPanel, { once: true });

    let tries = 0;
    const buildTimer = setInterval(() => {
        if (document.getElementById('cx-study-helper-panel')) { clearInterval(buildTimer); return; }
        if (document.body && isStudyPage()) buildPanel();
        if (++tries > 30) clearInterval(buildTimer);
    }, 1000);
})();
