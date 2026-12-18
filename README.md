# 学习通助手（cx-study-helper）

一个轻量、无第三方依赖的 Chromium / Edge Manifest V3 扩展，用于辅助学习通课程页（`studentstudy`）的视频播放：

- 视频首次可播时自动播放（解除静音失败则静音播放），**保持原生 1x**；
- 视频播完后自动切到下一个 `Video Watching` 小节，中间练习默认跳过；也可在面板上关闭自动切换；
- 鼠标离开视频区域 / 窗口失焦导致平台暂停时，会自动恢复播放（检测到视频内弹题时不抢播）；
- 课程页右下角悬浮面板：上一节 / 下一节 / 下一视频（跳过练习），并显示当前节与下一节；
- 不修改 `playbackRate`，不发起任何网络请求，不收集任何数据。

> 测试环境：Edge 159（Chromium 159）+ 学习通 `mooc1.chaoxing.com/mycourse/studentstudy?...&mooc2=1` 页面，2026-12。  
> 依赖页面结构 `#coursetree` / `.posCatalog_name` / `cur<chapterId>` 与视频标题 `Video Watching`，平台改版后可能需要更新 `content.js` 顶部的 `CONFIG`。

## 安装（加载已解压扩展）

1. 下载或克隆本仓库到本地目录（目录里直接有 `manifest.json`）。
2. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`）。
3. 打开右上角（Edge 为左侧）的「开发人员模式」。
4. 点击「加载解压缩的扩展」/「加载已解压的扩展程序」，选择本仓库根目录。
5. 打开学习通课程播放页（`.../mycourse/studentstudy...`）。页面右下角出现「学习通助手（原生 1x）」面板即生效；否则刷新一次页面。

## 使用

- 面板按钮：
  - **上一节 / 下一节**：按课程目录顺序切换小节；
  - **下一视频 ▶（跳过练习）**：直接切到后面最近的一个 `Video Watching`，跳过中间的 Exercise 等练习；
  - **视频播完自动下一视频**（复选框）：默认开启；开启时视频结束后自动切到下一个视频（练习跳过），关闭后只保留手动按钮。
- 面板状态行显示：`当前：<标题> · 下一节：<标题>`。
- 配置持久化在 `localStorage` 的 `cxStudyHelperAutoNext`（`'0'` 为关闭，其他为开启）。

## 工作方式（给想改代码的人）

`content.js` 被注入所有 `*.chaoxing.com` 页面及其中 iframe（`all_frames: true`），按 `window.top === window` 区分顶层与子 frame：

- **视频（所有 frame）**
  - 用 `WeakSet` 记录已挂钩的 `<video>`，通过 `MutationObserver` + 定时扫描发现新视频；
  - 首次可播时（`loadedmetadata` / `canplay`）调用 `video.play()`，失败则 `muted = true` 重试；启动阶段最多重试约 60 秒；
  - 视频 `ended` → 顶层：顶层 frame 用 `CustomEvent`，子 frame 用 `window.top.postMessage({ source, type: 'ended' }, '*')` 通知；
  - 视频 `pause`（非 ended）→ 600ms 后尝试恢复，最多重试 6 次；若 `isAutoEnabled()` 为假或检测到弹题（`isQuizShowing()` 命中可见的 `[class*="videoquiz"]` / `.tkTopic` 等）则不恢复；
  - 页面重新可见 / 窗口 focus 时也会尝试恢复一次；
  - 不写 `playbackRate`、不拦截 `visibilitychange` / `blur` 等事件。
- **顶层课程页**
  - 目录节点：`#coursetree` 下 `id` 为 `cur<数字>` 的节点，取其内部 `.posCatalog_name` 的 `title` 作为小节名；点击该 `span` 触发学习通自带的 `getTeacherAjax(...)` 跳转；
  - 当前节：优先用 URL 的 `chapterId` 匹配节点 id，其次用 `.posCatalog_active`；
  - 视频结束 1.5s 后（等平台上报进度）查找下一个标题匹配 `/video\s*watching|视频/i` 的节点并点击；找不到则停止并提示；
  - 悬浮面板只在课程页创建（路径包含 `studentstudy` 或存在 `#coursetree`），样式内联，不依赖外部资源。
- **可调项**都集中在 `content.js` 顶部的 `CONFIG`（选择器、标题正则、各延时/重试次数、storage key）。

## 已知限制

- 视频内的弹题、人脸抽查不会自动作答；弹题出现时不会抢播（停在题目处）。
- 平台对未完成的任务点可能限制倍速/拖拽/离开页面；本扩展保持 1x，不绕过这些限制。页面被切走或最小化时，平台可能暂停视频或不计入观看时长，浏览器后台节流也会让自动恢复变慢。
- 不处理非 `Video Watching` 的小节内容；练习不会自动完成；跳过练习前请确认自己的课程要求。
- 学习通改版（目录、标题、播放器结构变化）后可能需要更新 `CONFIG.selectors` / `videoTitlePattern` / 恢复逻辑。

## 目录结构

```
cx-study-helper/
├─ manifest.json
├─ content.js
├─ icons/
│  ├─ icon16.png
│  ├─ icon48.png
│  └─ icon128.png
├─ README.md
├─ LICENSE
└─ .gitignore
```

## 隐私

扩展没有 `fetch` / XHR / WebSocket / 外部请求，无 `permissions` 声明（只声明了 `content_scripts` 匹配 `*://*.chaoxing.com/*`），也不会向任何服务器上传数据。唯一本地存储是 `localStorage` 中的 `cxStudyHelperAutoNext`。

## 免责声明

本项目仅供学习、自动化研究及个人使用，与超星/学习通官方无关，未使用其商标或图标。使用前请确认符合所在学校及平台的规定，因使用产生的任何后果由使用者自行承担。

## License

[MIT](./LICENSE)
