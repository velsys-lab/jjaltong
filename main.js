const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell } = require("electron");
const crypto = require("crypto");
const https = require("https");
const http = require("http");
const os = require("os");
const fss = require("fs");
const fs = require("fs/promises");
const path = require("path");

const fixedUserDataPath = path.join(app.getPath("appData"), "jjaltong");
app.setPath("userData", fixedUserDataPath);
const previewNext = !app.isPackaged && process.argv.includes("--next-ui");
const fixedChromiumCachePath = path.join(fixedUserDataPath, "chromium-cache");
app.commandLine.appendSwitch("disk-cache-dir", fixedChromiumCachePath);
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const thumbnailCacheVersion = 1;
const scanCacheIndexVersion = 1;
const dimensionCacheVersion = 1;
const metadataParserVersion = 5;
const promptSearchVersion = 4;
const defaultThumbnailSize = 420;
const defaultThumbnailQuality = "balanced";
const DEBUG_THUMBNAIL_CACHE = false;
let metadataCache = {};
let metadataSaveTimer = null;
let thumbnailCacheManifest = { version: thumbnailCacheVersion, items: {} };
let thumbnailManifestSaveTimer = null;
let scanCacheIndex = { version: scanCacheIndexVersion, items: {} };
let scanCacheIndexSaveTimer = null;
let mobileShareServer = null;
let mobileSharePort = null;
let latestMobileShareToken = null;
const mobileShareSessions = new Map();
const mobileShareSessionTtlMs = 60 * 60 * 1000;
const mobileShareDefaultPort = 4983;
let mobileShareCleanupTimer = null;
let mainWindow = null;
let mobileApiRequestId = 0;
const mobileApiRequests = new Map();
const gotTheSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotTheSingleInstanceLock) {
  app.quit();
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }

  mainWindow.focus();
  return true;
}

if (gotTheSingleInstanceLock) {
  app.on("second-instance", () => {
    focusMainWindow();
  });
}

function getCachePath() {
  return path.join(app.getPath("userData"), "cache", "metadata.json");
}

function getThumbnailDir() {
  return path.join(app.getPath("userData"), "thumbnail-cache");
}

function getLegacyThumbnailDir() {
  return path.join(app.getPath("userData"), "cache", "thumbnails");
}

function getThumbnailManifestPath() {
  return path.join(getThumbnailDir(), "index.json");
}

function getScanCacheIndexPath() {
  return path.join(app.getPath("userData"), "scan-cache-index.json");
}

function logThumbnailCacheDebug(message, data = {}) {
  if (DEBUG_THUMBNAIL_CACHE) {
    console.debug("[thumbnail-cache]", message, data);
  }
}

function getMobilePreviewDir() {
  return path.join(app.getPath("userData"), "cache", "mobile-previews");
}

function getFileCacheKey(file) {
  return `${file.path}|${file.size}|${file.lastModified}`;
}

function getScanFileDescriptor(file) {
  const filePath = String(file?.path || "");
  const fileSize = Number(file?.size || 0);
  const modifiedTime = Number(file?.lastModified || file?.modifiedTime || 0);

  return {
    filePath,
    normalizedPath: normalizePathForCache(filePath),
    fileSize,
    modifiedTime
  };
}

function getScanCacheKey(file) {
  const descriptor = getScanFileDescriptor(file);
  return crypto.createHash("sha1").update(JSON.stringify({
    filePath: descriptor.normalizedPath,
    fileSize: descriptor.fileSize,
    modifiedTime: descriptor.modifiedTime,
    version: scanCacheIndexVersion
  })).digest("hex");
}

function normalizePathForCache(filePath) {
  const resolvedPath = path.resolve(String(filePath || ""));
  const normalizedPath = resolvedPath.replace(/[\\/]+/g, "/");
  return process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
}

function getThumbnailCacheOptions(file = {}) {
  const requestedSize = Number(file.thumbnailSize || defaultThumbnailSize);
  const thumbnailSize = Math.max(120, Math.min(960, Number.isFinite(requestedSize) ? requestedSize : defaultThumbnailSize));
  const thumbnailQuality = String(file.thumbnailQuality || defaultThumbnailQuality);

  return {
    thumbnailSize,
    thumbnailQuality,
    version: thumbnailCacheVersion
  };
}

function getThumbnailCacheDescriptor(file) {
  const filePath = String(file?.path || "");
  const fileSize = Number(file?.size || 0);
  const modifiedTime = Number(file?.lastModified || file?.modifiedTime || 0);
  const options = getThumbnailCacheOptions(file);

  return {
    filePath,
    normalizedPath: normalizePathForCache(filePath),
    fileSize,
    modifiedTime,
    thumbnailSize: options.thumbnailSize,
    thumbnailQuality: options.thumbnailQuality,
    version: options.version
  };
}

function getThumbnailCacheKey(file) {
  const descriptor = getThumbnailCacheDescriptor(file);
  return crypto.createHash("sha1").update(JSON.stringify({
    filePath: descriptor.normalizedPath,
    fileSize: descriptor.fileSize,
    modifiedTime: descriptor.modifiedTime,
    thumbnailSize: descriptor.thumbnailSize,
    thumbnailQuality: descriptor.thumbnailQuality,
    version: descriptor.version
  })).digest("hex");
}

function getThumbnailPath(file) {
  const key = getThumbnailCacheKey(file);
  return path.join(getThumbnailDir(), `${key}.png`);
}

function getLegacyThumbnailPath(file) {
  const key = crypto.createHash("sha1").update(getFileCacheKey(file)).digest("hex");
  return path.join(getLegacyThumbnailDir(), `${key}.png`);
}

function promoteLegacyThumbnail(file, thumbnailPath) {
  const options = getThumbnailCacheOptions(file);

  if (options.thumbnailSize !== defaultThumbnailSize || options.thumbnailQuality !== defaultThumbnailQuality) {
    return false;
  }

  const legacyThumbnailPath = getLegacyThumbnailPath(file);

  if (!fss.existsSync(legacyThumbnailPath)) {
    return false;
  }

  fss.mkdirSync(getThumbnailDir(), { recursive: true });
  fss.copyFileSync(legacyThumbnailPath, thumbnailPath);
  setThumbnailManifestEntry(file, thumbnailPath);
  logThumbnailCacheDebug("legacy thumbnail promoted", {
    path: file.path,
    legacyThumbnailPath,
    thumbnailPath
  });
  return true;
}

function getMobilePreviewPath(file, previewSize = 1600) {
  const key = crypto.createHash("sha1").update(`${getFileCacheKey(file)}|mobile-preview-${previewSize}`).digest("hex");
  return path.join(getMobilePreviewDir(), `${key}.jpg`);
}

function sendNativeFileDragError(webContents, message) {
  webContents.send("native-file-drag-error", message);
}

function getNativeDragIcon(filePath, thumbnailPath) {
  const iconCandidates = [thumbnailPath, filePath]
    .filter((candidate) => candidate && path.isAbsolute(candidate) && fss.existsSync(candidate));

  for (const candidate of iconCandidates) {
    const icon = nativeImage.createFromPath(candidate);

    if (!icon.isEmpty()) {
      return icon;
    }
  }

  return nativeImage.createEmpty();
}

function getMimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();

  if (extension === ".jpg" || extension === ".jpeg") {
    return "image/jpeg";
  }

  if (extension === ".webp") {
    return "image/webp";
  }

  if (extension === ".gif") {
    return "image/gif";
  }

  return "image/png";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function getShareBaseUrls(port) {
  const urls = [];
  const interfaces = os.networkInterfaces();

  Object.values(interfaces).flat().forEach((network) => {
    if (!network || network.family !== "IPv4" || network.internal) {
      return;
    }

    const host = network.address;
    const type = host.startsWith("100.") ? "tailscale" : "local";
    urls.push({ type, host, url: `http://${host}:${port}` });
  });

  urls.sort((a, b) => {
    if (a.type === b.type) {
      return a.host.localeCompare(b.host);
    }

    return a.type === "tailscale" ? -1 : 1;
  });

  return [{ type: "pc", host: "127.0.0.1", url: `http://127.0.0.1:${port}` }, ...urls];
}

function normalizeMobileShareExpireHours(expireHours = 1) {
  if (expireHours === "never") {
    return null;
  }

  const numericHours = Number(expireHours);

  if (!Number.isFinite(numericHours)) {
    return 1;
  }

  return Math.max(1, Math.min(24 * 365 * 20, numericHours));
}

function getMobileShareExpiresAt(expireHours = 1) {
  const normalizedHours = normalizeMobileShareExpireHours(expireHours);
  return normalizedHours === null ? null : Date.now() + normalizedHours * 60 * 60 * 1000;
}

function buildMobileShareUrls(port, token = latestMobileShareToken) {
  return getShareBaseUrls(port).map((item) => ({
    ...item,
    url: token
      ? `${item.url}/mobile?token=${encodeURIComponent(token)}`
      : `${item.url}/mobile`,
    legacyUrl: token ? `${item.url}/s/${token}` : "",
    shortUrl: `${item.url}/`
  }));
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function readJsonRequestBody(request) {
  return new Promise((resolve) => {
    const chunks = [];

    request.on("data", (chunk) => {
      chunks.push(chunk);
    });

    request.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve({});
      }
    });

    request.on("error", () => resolve({}));
  });
}

function requestMobileRenderer(payload) {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      resolve({ ok: false, error: "PC 앱 화면이 준비되지 않았어요." });
      return;
    }

    const requestId = `${Date.now()}-${mobileApiRequestId += 1}`;
    const timer = setTimeout(() => {
      mobileApiRequests.delete(requestId);
      resolve({ ok: false, error: "PC 앱에서 모바일 요청 응답이 없습니다." });
    }, 5000);

    mobileApiRequests.set(requestId, { resolve, timer });
    mainWindow.webContents.send("mobile-api-request", {
      requestId,
      payload
    });
  });
}

async function getMobileState(session) {
  const requestedIndex = Math.max(0, Math.min(Number(session.currentIndex || 0), session.files.length - 1));
  const result = await requestMobileRenderer({
    type: "state",
    token: session.token || "",
    files: session.files,
    currentIndex: requestedIndex
  });

  return result?.ok ? result : {
    ok: false,
    error: result?.error || "모바일 상태를 불러오지 못했어요.",
    files: session.files.map((file, index) => ({
      index,
      imageId: file.imageId || "",
      name: file.name,
      status: "unknown",
      statusLabel: "확인 중",
      fileUrl: `/s/${session.token}/file/${index}`,
      downloadUrl: `/s/${session.token}/download/${index}`
    })),
    currentIndex: requestedIndex,
    total: session.files.length
  };
}

function getMobileSessionFromRequest(request, url, body = {}) {
  const token = String(body.token || url.searchParams.get("token") || "").trim();

  if (!token) {
    return { error: "모바일 접속 토큰이 필요합니다." };
  }

  const session = mobileShareSessions.get(token);

  if (!session) {
    return { error: "모바일 접속 토큰이 만료되었어요. PC 앱에서 폰 공유를 다시 열어주세요." };
  }

  session.token = token;
  return { token, session };
}

async function handleMobileApiRequest(request, response, url, parts) {
  if (parts[0] !== "api" || parts[1] !== "mobile") {
    return false;
  }

  cleanupMobileShareSessions();

  const action = parts[2] || "state";
  const body = request.method === "POST" ? await readJsonRequestBody(request) : {};
  const sessionResult = getMobileSessionFromRequest(request, url, body);

  if (!sessionResult.session) {
    sendJson(response, 401, { ok: false, error: sessionResult.error });
    return true;
  }

  const { token, session } = sessionResult;

  if (action === "state") {
    sendJson(response, 200, await getMobileState(session));
    return true;
  }

  if (action === "navigate") {
    const direction = body.direction === "prev" ? -1 : 1;
    const total = session.files.length;
    session.currentIndex = total > 0
      ? (Math.max(0, Number(session.currentIndex || 0)) + direction + total) % total
      : 0;
    sendJson(response, 200, await getMobileState(session));
    return true;
  }

  if (action === "classify") {
    const imageId = String(body.imageId || "");
    const requestedIndex = session.files.findIndex((file) => file.imageId === imageId);
    const result = await requestMobileRenderer({
      type: "classify",
      files: session.files,
      imageId,
      action: body.action,
      currentIndex: requestedIndex >= 0 ? requestedIndex : Number(session.currentIndex || 0)
    });

    if (!result?.ok) {
      sendJson(response, 400, result || { ok: false, error: "분류에 실패했어요." });
      return true;
    }

    sendJson(response, 200, result);
    return true;
  }

  if (action === "undo") {
    const result = await requestMobileRenderer({
      type: "undo",
      files: session.files,
      currentIndex: Number(session.currentIndex || 0)
    });

    if (!result?.ok) {
      sendJson(response, 400, result || { ok: false, error: "되돌리기에 실패했어요." });
      return true;
    }

    if (result.restoredImageId) {
      const restoredIndex = session.files.findIndex((file) => file.imageId === result.restoredImageId);

      if (restoredIndex !== -1) {
        session.currentIndex = restoredIndex;
      }
    }

    sendJson(response, 200, result);
    return true;
  }

  sendJson(response, 404, { ok: false, error: "지원하지 않는 모바일 API입니다." });
  return true;
}

function cleanupMobileShareSessions() {
  const now = Date.now();

  mobileShareSessions.forEach((session, token) => {
    const expiresAt = session?.expiresAt === null
      ? null
      : session?.expiresAt || (session?.createdAt ? session.createdAt + mobileShareSessionTtlMs : 0);

    if (expiresAt !== null && (!expiresAt || now > expiresAt)) {
      mobileShareSessions.delete(token);
    }
  });

  if (latestMobileShareToken && !mobileShareSessions.has(latestMobileShareToken)) {
    latestMobileShareToken = null;
  }
}

function ensureMobileShareCleanupTimer() {
  if (mobileShareCleanupTimer) {
    return;
  }

  mobileShareCleanupTimer = setInterval(cleanupMobileShareSessions, 10 * 60 * 1000);

  if (mobileShareCleanupTimer.unref) {
    mobileShareCleanupTimer.unref();
  }
}

function buildMobileSharePage(token, session) {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#111318">
  <link rel="manifest" href="/s/${token}/manifest.json">
  <title>짤통 모바일</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Arial, sans-serif;
      background: #111318;
      color: #f2f4f8;
      overscroll-behavior: contain;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 2;
      padding: 14px 14px 10px;
      background: rgba(17, 19, 24, 0.92);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid #2c323d;
    }
    h1 {
      margin: 0 0 4px;
      font-size: 18px;
    }
    .sub {
      color: #b7bfcc;
      font-size: 13px;
    }
    .status-line {
      margin-top: 8px;
      color: #d7dde8;
      font-size: 12px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 10px;
      padding: 12px;
    }
    .card {
      min-width: 0;
      overflow: hidden;
      border: 1px solid #2c323d;
      border-radius: 8px;
      background: #1a1f27;
    }
    .card img {
      display: block;
      width: 100%;
      height: 210px;
      object-fit: contain;
      background: #07080a;
    }
    .name {
      padding: 8px 9px 0;
      min-height: 36px;
      color: #dce2ec;
      font-size: 12px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .badge {
      display: inline-flex;
      margin: 8px 9px 0;
      padding: 4px 7px;
      border-radius: 999px;
      background: #303744;
      color: #d9e2f0;
      font-size: 12px;
    }
    .badge.status-best { background: #8a6416; color: #fff3cf; }
    .badge.status-favorite { background: #1f5fd0; color: #fff; }
    .badge.status-secondary { background: #445168; color: #f2f4f8; }
    .badge.status-rejected { background: #6f2430; color: #ffe0e5; }
    .actions {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 6px;
      padding: 8px;
    }
    a, button {
      display: block;
      width: 100%;
      padding: 9px 6px;
      border: 1px solid #3d4655;
      border-radius: 6px;
      background: #242b36;
      color: #f2f4f8;
      text-align: center;
      text-decoration: none;
      font: inherit;
      font-size: 13px;
    }
    button:active, a:active {
      background: #3168d8;
    }
    .class-actions {
      grid-template-columns: repeat(5, 1fr);
      padding-top: 4px;
    }
    .class-actions button,
    .viewer-class-actions button {
      font-weight: 700;
    }
    .best-button { background: #6d5117; border-color: #9f7a25; }
    .favorite-button { background: #1f5fd0; border-color: #4f8cff; }
    .secondary-button { background: #394557; border-color: #58677d; }
    .reject-button { background: #762634; border-color: #aa4051; }
    .empty {
      padding: 30px 16px;
      color: #b7bfcc;
      text-align: center;
    }
    .viewer {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 10;
      grid-template-rows: auto minmax(0, 1fr) auto;
      background: #080a0e;
    }
    .viewer.is-open {
      display: grid;
    }
    .viewer-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 8px;
      align-items: start;
      padding: 10px 12px;
      border-bottom: 1px solid #252b35;
      background: rgba(8, 10, 14, 0.94);
    }
    .viewer-title {
      min-width: 0;
    }
    .viewer-count {
      color: #8fb4ff;
      font-size: 13px;
      font-weight: 700;
    }
    .viewer-name {
      margin-top: 3px;
      color: #dce2ec;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .viewer-stage {
      display: grid;
      place-items: center;
      min-width: 0;
      min-height: 0;
      touch-action: pan-y;
    }
    .viewer-stage img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: contain;
      user-select: none;
      -webkit-user-drag: none;
      transition: opacity 120ms ease;
    }
    .viewer-stage img.is-loading {
      opacity: 0.35;
    }
    .viewer-actions {
      display: grid;
      gap: 8px;
      padding: 10px;
      padding-bottom: calc(10px + env(safe-area-inset-bottom));
      border-top: 1px solid #252b35;
      background: rgba(17, 19, 24, 0.98);
    }
    .viewer-class-actions,
    .viewer-nav-actions {
      display: grid;
      gap: 7px;
    }
    .viewer-class-actions {
      grid-template-columns: repeat(5, 1fr);
    }
    .viewer-nav-actions {
      grid-template-columns: repeat(4, 1fr);
    }
    .close-button {
      width: 42px;
      height: 38px;
      padding: 0;
      font-size: 22px;
    }
    .toast {
      position: fixed;
      left: 12px;
      right: 12px;
      bottom: calc(14px + env(safe-area-inset-bottom));
      z-index: 20;
      display: none;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(33, 39, 49, 0.96);
      color: #fff;
      text-align: center;
      font-size: 13px;
    }
    .toast.is-open { display: block; }
  </style>
</head>
<body>
  <header>
    <h1>짤통 모바일</h1>
    <div class="sub">이미지를 터치해서 크게 보고 바로 분류합니다.</div>
    <div class="status-line" id="statusLine">${session.files.length}장 · 상태 불러오는 중</div>
  </header>
  <main class="grid" id="grid"></main>
  <section class="viewer" id="viewer" aria-label="모바일 분류 화면">
    <div class="viewer-head">
      <div class="viewer-title">
        <div class="viewer-count" id="viewerCount">0 / 0 · 미선별</div>
        <div class="viewer-name" id="viewerName"></div>
      </div>
      <button class="close-button" id="viewerCloseButton" type="button" aria-label="닫기">×</button>
    </div>
    <div class="viewer-stage" id="viewerStage">
      <img id="viewerImage" alt="">
    </div>
    <div class="viewer-actions">
      <div class="viewer-class-actions">
        <button class="best-button" type="button" data-class-action="best">베스트</button>
        <button class="favorite-button" type="button" data-class-action="favorite">1군</button>
        <button class="secondary-button" type="button" data-class-action="secondary">2군</button>
        <button class="reject-button" type="button" data-class-action="reject">버림</button>
        <button class="reject-button" type="button" data-class-action="red">Red</button>
      </div>
      <div class="viewer-nav-actions">
        <button type="button" data-nav="prev">이전</button>
        <button type="button" data-undo="true">되돌리기</button>
        <button type="button" data-nav="next">다음</button>
        <button type="button" data-share-current="true">공유</button>
      </div>
    </div>
  </section>
  <div class="toast" id="toast"></div>
  <script>
    const token = ${JSON.stringify(token)};
    const grid = document.querySelector("#grid");
    const statusLine = document.querySelector("#statusLine");
    const viewer = document.querySelector("#viewer");
    const viewerStage = document.querySelector("#viewerStage");
    const viewerImage = document.querySelector("#viewerImage");
    const viewerCount = document.querySelector("#viewerCount");
    const viewerName = document.querySelector("#viewerName");
    const viewerCloseButton = document.querySelector("#viewerCloseButton");
    const toast = document.querySelector("#toast");
    let state = { ok: false, files: [], currentIndex: 0, total: 0 };
    let touchStartX = 0;
    let touchStartY = 0;
    let swiping = false;
    let busy = false;
    let mobileViewerImageId = "";
    let mobileViewerIndex = 0;
    let navigationSerial = 0;
    const mobilePreloadCache = new Map();
    const mobilePreloadMax = 18;
    const DEBUG_MOBILE_NAVIGATION = false;
    const DEBUG_MOBILE_PERFORMANCE = false;

    function logMobileNavigation(message, data) {
      if (DEBUG_MOBILE_NAVIGATION) {
        console.log("[mobile-navigation]", message, data || {});
      }
    }

    function logMobilePerformance(message, data) {
      if (DEBUG_MOBILE_PERFORMANCE) {
        console.log("[mobile-performance]", message, data || {});
      }
    }

    function showToast(message) {
      toast.textContent = message;
      toast.classList.add("is-open");
      clearTimeout(showToast.timer);
      showToast.timer = setTimeout(function () {
        toast.classList.remove("is-open");
      }, 1500);
    }

    async function requestApi(action, body) {
      const options = body
        ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.assign({ token: token }, body))
        }
        : { method: "GET" };
      const response = await fetch("/api/mobile/" + action + "?token=" + encodeURIComponent(token), options);
      const result = await response.json();
      if (action === "state") {
        logMobilePerformance("mobile state response size", {
          bytes: JSON.stringify(result).length,
          fileCount: Array.isArray(result.files) ? result.files.length : 0
        });
      }
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "요청에 실패했어요.");
      }
      return result;
    }

    function statusClass(file) {
      return "status-" + (file.status || "unreviewed");
    }

    function getMobileImageSrc(file) {
      return file?.previewUrl || file?.fileUrl || "";
    }

    function getMobileImageIds() {
      return state.files.map(function (file) {
        return file.imageId;
      });
    }

    function getMobileImageById(imageId) {
      return state.files.find(function (file) {
        return file.imageId === imageId;
      }) || null;
    }

    function getMobileCurrentIndex() {
      const index = state.files.findIndex(function (file) {
        return file.imageId === mobileViewerImageId;
      });

      logMobileNavigation("resolved current index", {
        mobileViewerImageId: mobileViewerImageId,
        resolvedIndex: index,
        mobileImageIdsLength: state.files.length
      });

      return index;
    }

    function currentFile() {
      return mobileViewerImageId
        ? getMobileImageById(mobileViewerImageId)
        : state.files[state.currentIndex] || null;
    }

    function applyState(nextState) {
      const wasViewerOpen = viewer.classList.contains("is-open");
      const preservedImageId = mobileViewerImageId;
      const preservedIndex = mobileViewerIndex;
      state = nextState || state;
      state.files = Array.isArray(state.files) ? state.files : [];
      state.currentIndex = Math.max(0, Math.min(Number(state.currentIndex || 0), Math.max(0, state.files.length - 1)));

      if (wasViewerOpen && preservedImageId) {
        const nextIndex = state.files.findIndex(function (file) {
          return file.imageId === preservedImageId;
        });

        logMobileNavigation("state reload, preserve viewer imageId", {
          preservedImageId: preservedImageId,
          resolvedIndex: nextIndex,
          previousIndex: preservedIndex
        });

        if (nextIndex !== -1) {
          mobileViewerImageId = preservedImageId;
          mobileViewerIndex = nextIndex;
          state.currentIndex = nextIndex;
        } else if (state.files.length > 0) {
          const fallbackIndex = Math.max(0, Math.min(preservedIndex, state.files.length - 1));
          mobileViewerImageId = state.files[fallbackIndex].imageId;
          mobileViewerIndex = fallbackIndex;
          state.currentIndex = fallbackIndex;
          logMobileNavigation("current image not found after reload", {
            preservedImageId: preservedImageId,
            fallbackIndex: fallbackIndex,
            fallbackImageId: mobileViewerImageId
          });
        } else {
          mobileViewerImageId = "";
          mobileViewerIndex = 0;
        }
      }

      renderGrid();
      renderViewer();
    }

    function renderGrid() {
      statusLine.textContent = state.files.length + "장 · " + (state.expiresText || "모바일 분류 가능");
      grid.innerHTML = "";

      if (state.files.length === 0) {
        grid.innerHTML = '<div class="empty">표시할 이미지가 없어요. PC 앱에서 폴더를 먼저 열어주세요.</div>';
        return;
      }

      const fragment = document.createDocumentFragment();
      state.files.forEach(function (file, index) {
        const card = document.createElement("article");
        const image = document.createElement("img");
        const badge = document.createElement("span");
        const name = document.createElement("div");
        const classActions = document.createElement("div");
        const actions = document.createElement("div");
        const viewButton = document.createElement("button");
        const saveLink = document.createElement("a");
        const shareButton = document.createElement("button");

        card.className = "card mobile-card";
        card.dataset.imageId = file.imageId || "";
        image.src = getMobileImageSrc(file);
        image.alt = file.name;
        image.loading = "lazy";
        image.addEventListener("click", function () { openMobileViewerByImageId(file.imageId); });
        badge.className = "badge " + statusClass(file);
        badge.textContent = (file.statusLabel || "미선별") + (file.red ? " · Red" : "");
        name.className = "name";
        name.textContent = file.name;
        classActions.className = "actions class-actions";
        [
          ["best", "베스트", "best-button"],
          ["favorite", "1군", "favorite-button"],
          ["secondary", "2군", "secondary-button"],
          ["reject", "버림", "reject-button"],
          ["red", "Red", "reject-button"]
        ].forEach(function (item) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = item[2];
          button.textContent = item[1];
          button.addEventListener("click", function () {
            openMobileViewerByImageId(file.imageId);
            classifyCurrent(item[0]);
          });
          classActions.appendChild(button);
        });
        actions.className = "actions";
        viewButton.type = "button";
        viewButton.textContent = "보기";
        viewButton.addEventListener("click", function () { openMobileViewerByImageId(file.imageId); });
        saveLink.textContent = "저장";
        saveLink.href = file.downloadUrl;
        shareButton.type = "button";
        shareButton.textContent = "공유";
        shareButton.addEventListener("click", function () { shareFile(file); });
        actions.appendChild(viewButton);
        actions.appendChild(saveLink);
        actions.appendChild(shareButton);
        card.appendChild(image);
        card.appendChild(badge);
        card.appendChild(name);
        card.appendChild(classActions);
        card.appendChild(actions);
        fragment.appendChild(card);
      });
      grid.appendChild(fragment);
    }

    function renderViewer() {
      const file = currentFile();
      if (!viewer.classList.contains("is-open") || !file) {
        return;
      }
      const startedAt = performance.now();
      const nextSrc = getMobileImageSrc(file);
      const serial = navigationSerial += 1;
      mobileViewerIndex = getMobileCurrentIndex();
      state.currentIndex = mobileViewerIndex;
      viewerImage.classList.add("is-loading");
      viewerImage.onload = function () {
        if (serial !== navigationSerial) return;
        viewerImage.classList.remove("is-loading");
        logMobilePerformance("viewer image request end", {
          imageId: file.imageId,
          durationMs: Math.round(performance.now() - startedAt),
          source: file.previewUrl ? "preview" : "original"
        });
      };
      viewerImage.onerror = function () {
        if (serial !== navigationSerial) return;
        viewerImage.classList.remove("is-loading");
        if (file.previewUrl && viewerImage.src !== file.fileUrl) {
          viewerImage.src = file.fileUrl;
        }
      };
      logMobilePerformance("viewer image request start", {
        imageId: file.imageId,
        source: file.previewUrl ? "preview" : "original"
      });
      viewerImage.src = nextSrc;
      viewerImage.alt = file.name;
      viewerCount.textContent = (mobileViewerIndex + 1) + " / " + state.files.length + " · " + (file.statusLabel || "미선별") + (file.red ? " · Red" : "");
      viewerName.textContent = file.name;
      preloadMobileImagesAround(mobileViewerIndex);
    }

    function openMobileViewerByImageId(imageId) {
      const index = state.files.findIndex(function (file) {
        return file.imageId === imageId;
      });

      logMobileNavigation("openMobileViewer imageId", {
        imageId: imageId,
        resolvedViewerIndex: index,
        mobileImageIdsLength: state.files.length
      });

      if (index === -1) {
        showToast("선택한 이미지를 현재 모바일 목록에서 찾지 못했어요.");
        return false;
      }

      mobileViewerImageId = imageId;
      mobileViewerIndex = index;
      state.currentIndex = index;
      viewer.classList.add("is-open");
      renderViewer();
      return true;
    }

    function openViewer(index) {
      const file = state.files[index];

      if (!file) {
        showToast("선택한 이미지를 현재 모바일 목록에서 찾지 못했어요.");
        return false;
      }

      return openMobileViewerByImageId(file.imageId);
    }

    function closeViewer() {
      viewer.classList.remove("is-open");
    }

    function clearOldMobilePreloadCache() {
      while (mobilePreloadCache.size > mobilePreloadMax) {
        const firstKey = mobilePreloadCache.keys().next().value;
        mobilePreloadCache.delete(firstKey);
      }
    }

    function preloadMobileImage(imageId) {
      const file = getMobileImageById(imageId);
      const src = getMobileImageSrc(file);

      if (!file || !src) {
        return;
      }

      if (mobilePreloadCache.has(imageId)) {
        const cached = mobilePreloadCache.get(imageId);
        mobilePreloadCache.delete(imageId);
        mobilePreloadCache.set(imageId, cached);
        logMobilePerformance("cache hit", { imageId: imageId });
        return;
      }

      logMobilePerformance("preload start", { imageId: imageId });
      const image = new Image();
      image.decoding = "async";
      image.onload = function () {
        logMobilePerformance("preload end", { imageId: imageId });
      };
      image.src = src;
      mobilePreloadCache.set(imageId, image);
      clearOldMobilePreloadCache();
    }

    function preloadMobileImagesAround(index) {
      if (index < 0) {
        return;
      }

      for (let offset = -2; offset <= 3; offset += 1) {
        if (offset === 0) continue;
        const file = state.files[index + offset];
        if (file?.imageId) {
          preloadMobileImage(file.imageId);
        }
      }
    }

    function goMobileRelative(delta) {
      const startedAt = performance.now();
      const currentIndex = getMobileCurrentIndex();

      if (currentIndex === -1) {
        showToast("현재 이미지를 목록에서 찾지 못했어요. 화면을 새로고침해주세요.");
        logMobileNavigation("current index missing on navigation", {
          mobileViewerImageId: mobileViewerImageId
        });
        return false;
      }

      const targetIndex = currentIndex + delta;
      const targetFile = state.files[targetIndex];

      logMobileNavigation(delta > 0 ? "next requested" : "prev requested", {
        currentImageId: mobileViewerImageId,
        currentIndex: currentIndex,
        targetIndex: targetIndex,
        targetImageId: targetFile?.imageId || ""
      });

      if (!targetFile) {
        showToast(delta > 0 ? "마지막 이미지입니다." : "첫 이미지입니다.");
        return false;
      }

      openMobileViewerByImageId(targetFile.imageId);
      logMobilePerformance("navigation render time", {
        durationMs: Math.round(performance.now() - startedAt)
      });
      return true;
    }

    function goMobileNext() {
      return goMobileRelative(1);
    }

    function goMobilePrev() {
      return goMobileRelative(-1);
    }

    function chooseNextImageAfterAction(beforeImageId, beforeIndex) {
      const currentIndex = state.files.findIndex(function (file) {
        return file.imageId === beforeImageId;
      });

      if (currentIndex !== -1) {
        const nextFile = state.files[currentIndex + 1] || state.files[currentIndex - 1];
        return nextFile?.imageId || beforeImageId;
      }

      const fallbackIndex = Math.max(0, Math.min(beforeIndex, state.files.length - 1));
      const fallbackId = state.files[fallbackIndex]?.imageId || "";
      logMobileNavigation("fallback target after classification", {
        beforeImageId: beforeImageId,
        beforeIndex: beforeIndex,
        fallbackIndex: fallbackIndex,
        fallbackImageId: fallbackId
      });
      return fallbackId;
    }

    function updateMobileFileStatus(imageId, status, statusLabel, red) {
      const file = getMobileImageById(imageId);

      if (!file) {
        return;
      }

      file.status = status || file.status;
      file.statusLabel = statusLabel || file.statusLabel;
      if (typeof red === "boolean") {
        file.red = red;
      }
      renderGrid();
      renderViewer();
    }

    async function classifyCurrent(action) {
      const file = currentFile();
      if (!file || busy) return;
      const beforeImageId = file.imageId;
      const beforeIndex = getMobileCurrentIndex();
      const optimisticStatus = action === "reject" ? "rejected" : action;
      const optimisticLabel = action === "red"
        ? file.statusLabel
        : action === "best"
        ? "베스트"
        : action === "favorite"
        ? "1군"
        : action === "secondary"
        ? "2군"
        : "버림";
      const nextImageId = action === "red" ? "" : chooseNextImageAfterAction(beforeImageId, beforeIndex);
      busy = true;
      updateMobileFileStatus(
        beforeImageId,
        action === "red" ? file.status : optimisticStatus,
        optimisticLabel,
        action === "red" ? !file.red : file.red
      );
      if (nextImageId && nextImageId !== beforeImageId) {
        openMobileViewerByImageId(nextImageId);
      }
      try {
        const result = await requestApi("classify", { imageId: file.imageId, action: action });
        if (result?.status) {
          updateMobileFileStatus(beforeImageId, result.status, result.statusLabel, result.red);
        }
      } catch (error) {
        showToast(error.message || "분류에 실패했어요.");
        openMobileViewerByImageId(beforeImageId);
      } finally {
        busy = false;
      }
    }
    async function undo() {
      if (busy) return;
      busy = true;
      try {
        const result = await requestApi("undo", {});
        if (result?.restoredImageId) {
          if (result.status) {
            updateMobileFileStatus(result.restoredImageId, result.status, result.statusLabel, result.red);
          }
          openMobileViewerByImageId(result.restoredImageId);
        }
      } catch (error) {
        showToast(error.message || "되돌릴 작업이 없어요.");
      } finally {
        busy = false;
      }
    }

    async function shareFile(file) {
      const url = location.origin + file.fileUrl;
      try {
        const response = await fetch(file.fileUrl);
        const blob = await response.blob();
        const shareFileObject = new File([blob], file.name, { type: blob.type || "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [shareFileObject] })) {
          await navigator.share({ files: [shareFileObject], title: file.name });
          return;
        }
        if (navigator.share) {
          await navigator.share({ title: file.name, url: url });
          return;
        }
      } catch {}
      location.href = file.downloadUrl;
    }

    document.addEventListener("click", function (event) {
      const classButton = event.target.closest("[data-class-action]");
      if (classButton) {
        classifyCurrent(classButton.dataset.classAction);
        return;
      }
      const navButton = event.target.closest("[data-nav]");
      if (navButton) {
        if (navButton.dataset.nav === "prev") {
          goMobilePrev();
        } else {
          goMobileNext();
        }
        return;
      }
      if (event.target.closest("[data-undo]")) {
        undo();
        return;
      }
      if (event.target.closest("[data-share-current]")) {
        const file = currentFile();
        if (file) shareFile(file);
      }
    });

    viewerCloseButton.addEventListener("click", closeViewer);

    viewerStage.addEventListener("touchstart", function (event) {
      if (event.target.closest("button, a")) return;
      const touch = event.touches[0];
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      swiping = true;
    }, { passive: true });

    viewerStage.addEventListener("touchmove", function (event) {
      if (!swiping) return;
      const touch = event.touches[0];
      const dx = touch.clientX - touchStartX;
      const dy = touch.clientY - touchStartY;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 16) {
        event.preventDefault();
      }
    }, { passive: false });

    viewerStage.addEventListener("touchend", function (event) {
      if (!swiping) return;
      swiping = false;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - touchStartX;
      const dy = touch.clientY - touchStartY;
      if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      if (dx < 0) {
        goMobileNext();
      } else {
        goMobilePrev();
      }
    }, { passive: true });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        closeViewer();
      }
    });

    requestApi("state")
      .then(applyState)
      .catch(function (error) {
        statusLine.textContent = error.message || "모바일 상태를 불러오지 못했어요.";
      });
  </script>
</body>
</html>`;
}

async function sendShareImage(request, response, session, index, download = false, usePreview = false) {
  const file = session.files[index];

  if (!file) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  let sourcePath = file.path;

  if (usePreview) {
    sourcePath = await createMobilePreview(file) || file.path;
  }

  let stat;

  try {
    stat = fss.statSync(sourcePath);
  } catch {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const etag = `"${Buffer.from(`${sourcePath}|${stat.size}|${stat.mtimeMs}`).toString("base64url")}"`;
  const lastModified = stat.mtime.toUTCString();

  if (request.headers["if-none-match"] === etag ||
      new Date(request.headers["if-modified-since"] || 0).getTime() >= Math.floor(stat.mtimeMs / 1000) * 1000) {
    response.writeHead(304, {
      ETag: etag,
      "Last-Modified": lastModified,
      "Cache-Control": "private, max-age=604800, immutable"
    });
    response.end();
    return;
  }

  const stream = fss.createReadStream(sourcePath);
  stream.on("error", () => {
    response.writeHead(404);
    response.end("Not found");
  });

  response.writeHead(200, {
    "Content-Type": usePreview && sourcePath !== file.path ? "image/jpeg" : getMimeType(file.path),
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "Cache-Control": "private, max-age=604800, immutable",
    ETag: etag,
    "Last-Modified": lastModified
  });
  stream.pipe(response);
}

function isDiscordWebhookUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"].includes(url.hostname) &&
      url.pathname.includes("/api/webhooks/");
  } catch {
    return false;
  }
}

function postDiscordWebhook(webhookUrl, files, content) {
  return new Promise(async (resolve, reject) => {
    if (!isDiscordWebhookUrl(webhookUrl)) {
      reject(new Error("올바른 Discord 웹훅 URL이 아닙니다."));
      return;
    }

    const url = new URL(webhookUrl);
    const boundary = `----image-tool-${crypto.randomBytes(12).toString("hex")}`;
    const chunks = [];
    const addText = (text) => chunks.push(Buffer.from(text, "utf8"));
    const payload = {
      content: content || `이미지 ${files.length}장`
    };

    addText(`--${boundary}\r\n`);
    addText('Content-Disposition: form-data; name="payload_json"\r\n');
    addText("Content-Type: application/json; charset=utf-8\r\n\r\n");
    addText(`${JSON.stringify(payload)}\r\n`);

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const buffer = await fs.readFile(file.path);
      addText(`--${boundary}\r\n`);
      addText(`Content-Disposition: form-data; name="files[${index}]"; filename="${encodeURIComponent(file.name)}"\r\n`);
      addText(`Content-Type: ${getMimeType(file.path)}\r\n\r\n`);
      chunks.push(buffer);
      addText("\r\n");
    }

    addText(`--${boundary}--\r\n`);

    const body = Buffer.concat(chunks);
    const request = https.request({
      method: "POST",
      hostname: url.hostname,
      path: `${url.pathname}${url.search}`,
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length
      }
    }, (response) => {
      const responseChunks = [];
      response.on("data", (chunk) => responseChunks.push(chunk));
      response.on("end", () => {
        const responseText = Buffer.concat(responseChunks).toString("utf8");

        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(true);
          return;
        }

        reject(new Error(responseText || `Discord 전송 실패 (${response.statusCode})`));
      });
    });

    request.on("error", reject);
    request.end(body);
  });
}

function postDiscordMessage(webhookUrl, content) {
  return new Promise((resolve, reject) => {
    if (!isDiscordWebhookUrl(webhookUrl)) {
      reject(new Error("올바른 Discord 웹훅 URL이 아닙니다."));
      return;
    }

    const url = new URL(webhookUrl);
    const body = Buffer.from(JSON.stringify({ content: String(content || "") }), "utf8");
    const request = https.request({
      method: "POST",
      hostname: url.hostname,
      path: `${url.pathname}${url.search}`,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": body.length
      }
    }, (response) => {
      const responseChunks = [];
      response.on("data", (chunk) => responseChunks.push(chunk));
      response.on("end", () => {
        const responseText = Buffer.concat(responseChunks).toString("utf8");

        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(true);
          return;
        }

        reject(new Error(responseText || `Discord 전송 실패 (${response.statusCode})`));
      });
    });

    request.on("error", reject);
    request.end(body);
  });
}

async function sendDiscordWebhookFiles(webhookUrl, files) {
  const validFiles = Array.isArray(files)
    ? files
      .filter((file) => file?.path && imageExtensions.has(path.extname(file.path).toLowerCase()))
      .map((file) => ({
        name: file.name || path.basename(file.path),
        path: file.path,
        size: Number(file.size || 0)
      }))
    : [];

  if (validFiles.length === 0) {
    return { ok: false, sent: 0, error: "보낼 이미지 파일이 없어요." };
  }

  const maxFileSize = 25 * 1024 * 1024;
  const sendableFiles = validFiles.filter((file) => file.size <= 0 || file.size <= maxFileSize);
  const skipped = validFiles.length - sendableFiles.length;

  if (sendableFiles.length === 0) {
    return { ok: false, sent: 0, skipped, error: "Discord 제한보다 큰 파일만 있어서 보내지 못했어요." };
  }

  let sent = 0;

  for (let index = 0; index < sendableFiles.length; index += 10) {
    const batch = sendableFiles.slice(index, index + 10);
    await postDiscordWebhook(
      webhookUrl,
      batch,
      `이미지 ${index + 1}-${index + batch.length} / ${sendableFiles.length}장`
    );
    sent += batch.length;
  }

  return { ok: true, sent, skipped };
}

async function ensureMobileShareServer() {
  if (mobileShareServer && mobileSharePort) {
    ensureMobileShareCleanupTimer();
    return mobileSharePort;
  }

  mobileShareServer = http.createServer((request, response) => {
    cleanupMobileShareSessions();

    const url = new URL(request.url, "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean);

    handleMobileApiRequest(request, response, url, parts)
      .then(async (handled) => {
        if (!handled) {
          await routeMobileShareRequest(request, response, url, parts);
        }
      })
      .catch(() => {
        if (!response.headersSent) {
          sendJson(response, 500, { ok: false, error: "모바일 요청 처리 중 오류가 발생했어요." });
        } else {
          response.end();
        }
      });
  });

  mobileSharePort = await new Promise((resolve, reject) => {
    mobileShareServer.once("error", reject);
    mobileShareServer.listen(mobileShareDefaultPort, "0.0.0.0", () => {
      mobileShareServer.off("error", reject);
      resolve(mobileShareServer.address().port);
    });
  });

  ensureMobileShareCleanupTimer();
  return mobileSharePort;
}

async function routeMobileShareRequest(request, response, url, parts) {
  if (parts.length === 0) {
    response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("모바일 접속 토큰이 필요합니다. PC 앱의 폰 공유 화면에서 접속 주소를 확인해주세요.");
    return;
  }

  if (parts[0] === "mobile") {
    const tokenFromPath = parts[1] || "";
    const tokenFromQuery = url.searchParams.get("token") || "";
    const token = tokenFromPath || tokenFromQuery;

    if (!token) {
      response.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("모바일 접속 토큰이 필요합니다. PC 앱의 폰 공유 화면에서 접속 주소를 확인해주세요.");
      return;
    }

    response.writeHead(302, { Location: `/s/${encodeURIComponent(token)}` });
    response.end();
    return;
  }

  if (!["share", "s"].includes(parts[0]) || !parts[1]) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const token = parts[1];
  const session = mobileShareSessions.get(token);

  if (!session) {
    response.writeHead(404);
    response.end("Share link expired");
    return;
  }

  if (parts.length === 2) {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(buildMobileSharePage(token, session));
    return;
  }

  if (parts[2] === "manifest.json") {
    response.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8" });
    response.end(JSON.stringify({
      name: "짤통 모바일",
      short_name: "짤통",
      start_url: `/mobile?token=${encodeURIComponent(token)}`,
      display: "standalone",
      background_color: "#111318",
      theme_color: "#111318"
    }));
    return;
  }

  if ((parts[2] === "file" || parts[2] === "download" || parts[2] === "preview") && parts[3]) {
    await sendShareImage(request, response, session, Number(parts[3]), parts[2] === "download", parts[2] === "preview");
    return;
  }

  response.writeHead(404);
  response.end("Not found");
}

function stopMobileShareServer() {
  return new Promise((resolve) => {
    if (!mobileShareServer) {
      mobileSharePort = null;
      resolve(true);
      return;
    }

    const server = mobileShareServer;
    mobileShareServer = null;
    mobileSharePort = null;
    server.close(() => resolve(true));
  });
}

function getMobileShareStatus() {
  cleanupMobileShareSessions();

  const latestSession = latestMobileShareToken
    ? mobileShareSessions.get(latestMobileShareToken)
    : null;

  return {
    ok: true,
    running: Boolean(mobileShareServer && mobileSharePort),
    port: mobileSharePort || mobileShareDefaultPort,
    token: latestMobileShareToken || "",
    sessionCount: mobileShareSessions.size,
    fileCount: latestSession?.files?.length || 0,
    expiresAt: latestSession?.expiresAt ?? null,
    urls: mobileSharePort ? buildMobileShareUrls(mobileSharePort) : []
  };
}

async function ensureCacheDir() {
  await fs.mkdir(path.dirname(getCachePath()), { recursive: true });
}

async function ensureThumbnailCacheDir() {
  await fs.mkdir(getThumbnailDir(), { recursive: true });
}

async function loadMetadataCache() {
  try {
    const text = await fs.readFile(getCachePath(), "utf8");
    metadataCache = JSON.parse(text);
  } catch {
    metadataCache = {};
  }
}

async function saveMetadataCache() {
  await ensureCacheDir();
  await fs.writeFile(getCachePath(), JSON.stringify(metadataCache), "utf8");
}

function scheduleMetadataCacheSave() {
  if (metadataSaveTimer) {
    clearTimeout(metadataSaveTimer);
  }

  metadataSaveTimer = setTimeout(() => {
    saveMetadataCache().catch(() => {});
  }, 500);
}

async function loadScanCacheIndex() {
  try {
    const text = await fs.readFile(getScanCacheIndexPath(), "utf8");
    const parsed = JSON.parse(text);
    scanCacheIndex = {
      version: scanCacheIndexVersion,
      items: parsed && typeof parsed.items === "object" && parsed.items ? parsed.items : {}
    };
  } catch {
    scanCacheIndex = { version: scanCacheIndexVersion, items: {} };
  }

  migrateMetadataCacheToScanIndex();
}

async function saveScanCacheIndex() {
  await fs.mkdir(path.dirname(getScanCacheIndexPath()), { recursive: true });
  await fs.writeFile(getScanCacheIndexPath(), JSON.stringify(scanCacheIndex), "utf8");
}

function scheduleScanCacheIndexSave() {
  if (scanCacheIndexSaveTimer) {
    clearTimeout(scanCacheIndexSaveTimer);
  }

  scanCacheIndexSaveTimer = setTimeout(() => {
    saveScanCacheIndex().catch(() => {});
  }, 1500);
}

function flushScanCacheIndexSync() {
  if (scanCacheIndexSaveTimer) {
    clearTimeout(scanCacheIndexSaveTimer);
    scanCacheIndexSaveTimer = null;
  }

  try {
    fss.mkdirSync(path.dirname(getScanCacheIndexPath()), { recursive: true });
    fss.writeFileSync(getScanCacheIndexPath(), JSON.stringify(scanCacheIndex), "utf8");
  } catch {
    // Best-effort shutdown flush. The next scan can repair the index.
  }
}

function parseLegacyMetadataCacheKey(cacheKey) {
  const parts = String(cacheKey || "").split("|");
  if (parts.length < 3) {
    return null;
  }

  const lastModified = Number(parts.pop());
  const fileSize = Number(parts.pop());
  const filePath = parts.join("|");

  if (!filePath || !Number.isFinite(fileSize) || !Number.isFinite(lastModified)) {
    return null;
  }

  return { path: filePath, size: fileSize, lastModified };
}

function parseImageSizeText(value) {
  const match = String(value || "").match(/(\d+)\s*[x×]\s*(\d+)/i);

  if (!match) {
    return null;
  }

  const width = Number(match[1]);
  const height = Number(match[2]);

  return width > 0 && height > 0 ? { width, height } : null;
}

function metadataIndexLooksUsable(metadata) {
  const promptData = metadata?.promptDisplayData || {};
  const finalPrompt = String(promptData.finalPrompt || "").trim();
  const negativePrompt = String(promptData.negativePrompt || "").trim();
  const hasNumericOnlyFinalPrompt = Boolean(finalPrompt) && /^[\d\s,.-]+$/.test(finalPrompt);
  const hasLoraInNegativePrompt = /<lora:|(?:^|\s)lora\s*[:=]/i.test(negativePrompt);

  return Boolean(
    metadata &&
    !hasNumericOnlyFinalPrompt &&
    !hasLoraInNegativePrompt &&
    metadata.metadataCacheVersion === metadataParserVersion &&
    metadata.promptSearchVersion === promptSearchVersion &&
    metadata.promptDisplayData &&
    Object.prototype.hasOwnProperty.call(metadata.promptDisplayData, "negativePrompt") &&
    Object.prototype.hasOwnProperty.call(metadata.promptDisplayData, "loras") &&
    metadata.modelName &&
    metadata.imageSize
  );
}

function getOrCreateScanCacheItem(file) {
  const descriptor = getScanFileDescriptor(file);
  const cacheKey = getScanCacheKey(file);
  const existing = scanCacheIndex.items[cacheKey] || {};

  scanCacheIndex.items[cacheKey] = {
    ...existing,
    filePath: descriptor.normalizedPath,
    originalFilePath: descriptor.filePath,
    fileSize: descriptor.fileSize,
    modifiedTime: descriptor.modifiedTime,
    cacheKey,
    updatedAt: Date.now()
  };

  return scanCacheIndex.items[cacheKey];
}

function buildScanMetadataEntry(metadata) {
  const promptData = metadata?.promptDisplayData || {};

  return {
    version: metadataParserVersion,
    promptSearchVersion,
    parsedAt: Date.now(),
    modelName: metadata?.modelName || "",
    imageSize: metadata?.imageSize || "",
    finalPrompt: promptData.finalPrompt || "",
    rawWildcardPrompt: promptData.rawWildcardPrompt || "",
    partialWildcardPrompt: promptData.partialWildcardPrompt || "",
    negativePrompt: promptData.negativePrompt || "",
    loras: Array.isArray(promptData.loras) ? promptData.loras : [],
    promptSearchText: metadata?.promptSearchText || "",
    value: metadata
  };
}

function setScanCacheMetadataEntry(file, metadata) {
  if (!file?.path || !metadataIndexLooksUsable(metadata)) {
    return false;
  }

  const item = getOrCreateScanCacheItem(file);
  item.metadata = buildScanMetadataEntry(metadata);

  const dimensions = parseImageSizeText(metadata.imageSize);
  if (dimensions) {
    item.dimensions = {
      version: dimensionCacheVersion,
      width: dimensions.width,
      height: dimensions.height,
      source: "metadata-cache",
      updatedAt: Date.now()
    };
  }

  scheduleScanCacheIndexSave();
  return true;
}

function setScanCacheDimensionEntry(file, dimensions, source = "unknown") {
  const width = Number(dimensions?.width || 0);
  const height = Number(dimensions?.height || 0);

  if (!file?.path || !width || !height) {
    return false;
  }

  const item = getOrCreateScanCacheItem(file);
  item.dimensions = {
    version: dimensionCacheVersion,
    width,
    height,
    source,
    updatedAt: Date.now()
  };

  scheduleScanCacheIndexSave();
  return true;
}

function getScanCacheIndexStatus(file, itemByPath = null) {
  if (!file?.path) {
    return {
      path: "",
      size: 0,
      lastModified: 0,
      cacheKey: "",
      dimensions: { ok: false, status: "missing", reason: "missing file path" },
      metadata: { ok: false, status: "missing", reason: "missing file path" }
    };
  }

  const descriptor = getScanFileDescriptor(file);
  const cacheKey = getScanCacheKey(file);
  const item = scanCacheIndex.items?.[cacheKey] || null;
  const staleItem = !item
    ? itemByPath
      ? itemByPath.get(descriptor.normalizedPath)
      : Object.values(scanCacheIndex.items || {}).find((candidate) => candidate?.filePath === descriptor.normalizedPath)
    : null;
  const base = {
    path: descriptor.filePath,
    size: descriptor.fileSize,
    lastModified: descriptor.modifiedTime,
    cacheKey
  };

  if (!item) {
    const status = staleItem ? "stale" : "missing";
    const reason = staleItem ? "file changed" : "index entry missing";
    return {
      ...base,
      dimensions: { ok: false, status, reason },
      metadata: { ok: false, status, reason }
    };
  }

  const dimensions = item.dimensions || null;
  const metadata = item.metadata || null;
  const dimensionsOk = Boolean(
    dimensions &&
    dimensions.version === dimensionCacheVersion &&
    Number(dimensions.width) > 0 &&
    Number(dimensions.height) > 0
  );
  const metadataOk = Boolean(
    metadata &&
    metadata.version === metadataParserVersion &&
    metadata.promptSearchVersion === promptSearchVersion &&
    metadataIndexLooksUsable(metadata.value)
  );

  return {
    ...base,
    dimensions: dimensionsOk
      ? {
        ok: true,
        status: "valid",
        reason: "scan index dimension cache",
        width: Number(dimensions.width),
        height: Number(dimensions.height),
        source: dimensions.source || "scan-cache-index"
      }
      : { ok: false, status: dimensions ? "broken" : "missing", reason: dimensions ? "invalid dimension index" : "dimension index missing" },
    metadata: metadataOk
      ? {
        ok: true,
        status: "valid",
        reason: "scan index metadata cache",
        value: metadata.value,
        modelName: metadata.modelName || metadata.value?.modelName || "",
        imageSize: metadata.imageSize || metadata.value?.imageSize || "",
        finalPrompt: metadata.finalPrompt || "",
        rawWildcardPrompt: metadata.rawWildcardPrompt || "",
        negativePrompt: metadata.negativePrompt || "",
        loras: metadata.loras || []
      }
      : { ok: false, status: metadata ? "broken" : "missing", reason: metadata ? "invalid metadata index" : "metadata index missing" }
  };
}

function migrateMetadataCacheToScanIndex() {
  let changed = false;

  Object.entries(metadataCache || {}).forEach(([cacheKey, metadata]) => {
    if (!metadataIndexLooksUsable(metadata)) {
      return;
    }

    const file = parseLegacyMetadataCacheKey(cacheKey);
    if (!file) {
      return;
    }

    const scanKey = getScanCacheKey(file);
    if (scanCacheIndex.items?.[scanKey]?.metadata) {
      return;
    }

    setScanCacheMetadataEntry(file, metadata);
    changed = true;
  });

  if (changed) {
    scheduleScanCacheIndexSave();
  }
}

async function loadThumbnailManifest() {
  try {
    const text = await fs.readFile(getThumbnailManifestPath(), "utf8");
    const parsed = JSON.parse(text);
    thumbnailCacheManifest = {
      version: thumbnailCacheVersion,
      items: parsed && typeof parsed.items === "object" && parsed.items ? parsed.items : {}
    };
    logThumbnailCacheDebug("manifest loaded", {
      cacheDir: getThumbnailDir(),
      count: Object.keys(thumbnailCacheManifest.items).length
    });
  } catch {
    thumbnailCacheManifest = { version: thumbnailCacheVersion, items: {} };
    logThumbnailCacheDebug("manifest missing or broken", { cacheDir: getThumbnailDir() });
  }
}

async function saveThumbnailManifest() {
  await ensureThumbnailCacheDir();
  await fs.writeFile(getThumbnailManifestPath(), JSON.stringify(thumbnailCacheManifest), "utf8");
  logThumbnailCacheDebug("manifest saved", { count: Object.keys(thumbnailCacheManifest.items).length });
}

function scheduleThumbnailManifestSave() {
  if (thumbnailManifestSaveTimer) {
    clearTimeout(thumbnailManifestSaveTimer);
  }

  thumbnailManifestSaveTimer = setTimeout(() => {
    saveThumbnailManifest().catch(() => {});
  }, 1500);
}

function flushThumbnailManifestSync() {
  if (thumbnailManifestSaveTimer) {
    clearTimeout(thumbnailManifestSaveTimer);
    thumbnailManifestSaveTimer = null;
  }

  try {
    fss.mkdirSync(getThumbnailDir(), { recursive: true });
    fss.writeFileSync(getThumbnailManifestPath(), JSON.stringify(thumbnailCacheManifest), "utf8");
  } catch {
    // Best-effort shutdown flush. The next thumbnail generation can repair the manifest.
  }
}

function findThumbnailManifestItemByPath(descriptor) {
  return Object.entries(thumbnailCacheManifest.items || {}).find(([, item]) => (
    item?.filePath === descriptor.normalizedPath
  ));
}

function getThumbnailCacheStatus(file) {
  if (!file?.path) {
    return { ok: false, status: "missing", reason: "missing file path", cachePath: "", cacheKey: "" };
  }

  const descriptor = getThumbnailCacheDescriptor(file);
  const cacheKey = getThumbnailCacheKey(file);
  const expectedPath = getThumbnailPath(file);
  const item = thumbnailCacheManifest.items?.[cacheKey] || null;

  if (!item) {
    if (fss.existsSync(expectedPath)) {
      setThumbnailManifestEntry(file, expectedPath);
      logThumbnailCacheDebug("manifest repaired from existing thumbnail", {
        path: descriptor.filePath,
        cacheKey,
        cachePath: expectedPath
      });
      return { ok: true, status: "valid", reason: "manifest repaired", cachePath: expectedPath, cacheKey };
    }

    if (promoteLegacyThumbnail(file, expectedPath)) {
      return { ok: true, status: "valid", reason: "legacy thumbnail promoted", cachePath: expectedPath, cacheKey };
    }

    const staleItem = findThumbnailManifestItemByPath(descriptor);
    logThumbnailCacheDebug(staleItem ? "cache stale" : "cache miss", {
      path: descriptor.filePath,
      cacheKey
    });
    return {
      ok: false,
      status: staleItem ? "stale" : "missing",
      reason: staleItem ? "file or thumbnail settings changed" : "manifest entry missing",
      cachePath: expectedPath,
      cacheKey
    };
  }

  const manifestPath = String(item.thumbnailPath || expectedPath);
  const cachePath = path.isAbsolute(manifestPath) ? manifestPath : expectedPath;

  if (
    item.version !== thumbnailCacheVersion ||
    item.fileSize !== descriptor.fileSize ||
    item.modifiedTime !== descriptor.modifiedTime ||
    item.thumbnailSize !== descriptor.thumbnailSize ||
    item.thumbnailQuality !== descriptor.thumbnailQuality
  ) {
    logThumbnailCacheDebug("cache stale", { path: descriptor.filePath, cacheKey });
    return { ok: false, status: "stale", reason: "manifest metadata changed", cachePath: expectedPath, cacheKey };
  }

  if (!fss.existsSync(cachePath)) {
    logThumbnailCacheDebug("cache broken", { path: descriptor.filePath, cacheKey, cachePath });
    return { ok: false, status: "broken", reason: "thumbnail file missing", cachePath: expectedPath, cacheKey };
  }

  const dimensions = Number(item.imageWidth) > 0 && Number(item.imageHeight) > 0
    ? { width: Number(item.imageWidth), height: Number(item.imageHeight), source: "thumbnail-manifest" }
    : null;

  if (dimensions) {
    setScanCacheDimensionEntry(file, dimensions, "thumbnail-manifest");
  }

  logThumbnailCacheDebug("cache hit", { path: descriptor.filePath, cacheKey, cachePath });
  return { ok: true, status: "valid", reason: "valid thumbnail cache", cachePath, cacheKey, dimensions };
}

function setThumbnailManifestEntry(file, thumbnailPath, imageSize = null) {
  const descriptor = getThumbnailCacheDescriptor(file);
  const cacheKey = getThumbnailCacheKey(file);
  const width = Number(imageSize?.width || 0);
  const height = Number(imageSize?.height || 0);

  thumbnailCacheManifest.items[cacheKey] = {
    filePath: descriptor.normalizedPath,
    originalFilePath: descriptor.filePath,
    fileSize: descriptor.fileSize,
    modifiedTime: descriptor.modifiedTime,
    thumbnailPath,
    thumbnailSize: descriptor.thumbnailSize,
    thumbnailQuality: descriptor.thumbnailQuality,
    imageWidth: width || undefined,
    imageHeight: height || undefined,
    version: thumbnailCacheVersion,
    createdAt: Date.now()
  };

  scheduleThumbnailManifestSave();
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function createThumbnail(file) {
  if (!file?.path) {
    return null;
  }

  const cacheStatus = getThumbnailCacheStatus(file);

  if (cacheStatus.ok) {
    logThumbnailCacheDebug("skip create thumbnail: valid cache", { path: file.path, cachePath: cacheStatus.cachePath });
    return cacheStatus.cachePath;
  }

  const thumbnailPath = getThumbnailPath(file);

  if (await pathExists(thumbnailPath)) {
    setThumbnailManifestEntry(file, thumbnailPath);
    logThumbnailCacheDebug("manifest repaired from existing thumbnail", { path: file.path, thumbnailPath });
    return thumbnailPath;
  }

  const image = nativeImage.createFromPath(file.path);

  if (image.isEmpty()) {
    return null;
  }

  const size = image.getSize();
  setScanCacheDimensionEntry(file, size, "thumbnail-native-image");
  const { thumbnailSize, thumbnailQuality } = getThumbnailCacheOptions(file);
  const nativeQuality = thumbnailQuality === "quality" ? "best" : thumbnailQuality === "balanced" ? "better" : "good";
  const resizeOption = size.width >= size.height
    ? { width: thumbnailSize, quality: nativeQuality }
    : { height: thumbnailSize, quality: nativeQuality };
  const thumbnail = image.resize(resizeOption);
  await ensureThumbnailCacheDir();
  await fs.writeFile(thumbnailPath, thumbnail.toPNG());
  setThumbnailManifestEntry(file, thumbnailPath, size);
  logThumbnailCacheDebug("thumbnail generated", { path: file.path, thumbnailPath });
  return thumbnailPath;
}

async function createMobilePreview(file, previewSize = 1600) {
  if (!file?.path) {
    return null;
  }

  if (path.extname(file.path).toLowerCase() === ".gif") {
    return file.path;
  }

  const previewPath = getMobilePreviewPath(file, previewSize);

  if (await pathExists(previewPath)) {
    return previewPath;
  }

  const image = nativeImage.createFromPath(file.path);

  if (image.isEmpty()) {
    return file.path;
  }

  const size = image.getSize();

  if (!size.width || !size.height || Math.max(size.width, size.height) <= previewSize) {
    return file.path;
  }

  const resizeOption = size.width >= size.height
    ? { width: previewSize, quality: "good" }
    : { height: previewSize, quality: "good" };
  const preview = image.resize(resizeOption);

  await fs.mkdir(getMobilePreviewDir(), { recursive: true });
  await fs.writeFile(previewPath, preview.toJPEG(86));
  return previewPath;
}

async function collectImages(folderPath, rootFolderPath = folderPath, rootLabel = path.basename(folderPath)) {
  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(folderPath, entry.name);

    if (entry.isDirectory()) {
      try {
        files.push(...await collectImages(fullPath, rootFolderPath, rootLabel));
      } catch {
        // Skip folders that disappear or cannot be read while keeping the rest of the load going.
      }
      continue;
    }

    if (!entry.isFile() || !imageExtensions.has(path.extname(entry.name).toLowerCase())) {
      continue;
    }

    let stat;

    try {
      stat = await fs.stat(fullPath);
    } catch {
      continue;
    }

    files.push({
      name: entry.name,
      path: fullPath,
      relativePath: path.join(rootLabel, path.relative(rootFolderPath, fullPath)),
      rootFolderPath,
      sourceFolder: rootFolderPath,
      sourceFolderName: rootLabel,
      size: stat.size,
      lastModified: stat.mtimeMs,
      type: `image/${path.extname(entry.name).slice(1).replace("jpg", "jpeg")}`
    });
  }

  return files;
}

async function collectImagesFromFolders(folderPaths, onProgress = () => {}) {
  const files = [];
  const seenPaths = new Set();
  const loadedFolderPaths = [];
  const failedFolderPaths = [];
  const seenFolderPaths = new Set();
  const uniqueFolderPaths = folderPaths.filter(Boolean).filter((folderPath) => {
    const key = path.resolve(folderPath).toLowerCase();

    if (seenFolderPaths.has(key)) {
      return false;
    }

    seenFolderPaths.add(key);
    return true;
  });

  for (let index = 0; index < uniqueFolderPaths.length; index += 1) {
    const folderPath = uniqueFolderPaths[index];
    const folderName = path.basename(folderPath);

    try {
      const stat = await fs.stat(folderPath);

      if (!stat.isDirectory()) {
        throw new Error("Not a directory");
      }

      onProgress({
        index: index + 1,
        total: uniqueFolderPaths.length,
        folderPath,
        folderName,
        fileCount: files.length,
        phase: "reading"
      });

      const folderFiles = await collectImages(folderPath);

      folderFiles.forEach((file) => {
        const key = path.resolve(file.path).toLowerCase();

        if (seenPaths.has(key)) {
          return;
        }

        seenPaths.add(key);
        files.push(file);
      });

      loadedFolderPaths.push(folderPath);
      onProgress({
        index: index + 1,
        total: uniqueFolderPaths.length,
        folderPath,
        folderName,
        fileCount: files.length,
        phase: "done"
      });
    } catch {
      failedFolderPaths.push(folderPath);
      onProgress({
        index: index + 1,
        total: uniqueFolderPaths.length,
        folderPath,
        folderName,
        fileCount: files.length,
        phase: "failed"
      });
    }
  }

  return { files, folderPaths: loadedFolderPaths, failedFolderPaths };
}

function createWindow() {
  if (focusMainWindow()) {
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 980,
    minHeight: 680,
    title: previewNext ? "짤통 Next" : "짤통",
    autoHideMenuBar: previewNext,
    webPreferences: {
      ...(previewNext && { partition: "persist:jjaltong-next" }),
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile("index.html", previewNext ? { query: { ui: "next" } } : {});
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  return mainWindow;
}

if (gotTheSingleInstanceLock) {
app.whenReady().then(async () => {
  await loadMetadataCache();
  await loadScanCacheIndex();
  await loadThumbnailManifest();

  ipcMain.handle("get-app-version", async () => {
    return app.getVersion();
  });

  ipcMain.on("mobile-api-response", (_event, requestId, result) => {
    const pendingRequest = mobileApiRequests.get(requestId);

    if (!pendingRequest) {
      return;
    }

    clearTimeout(pendingRequest.timer);
    mobileApiRequests.delete(requestId);
    pendingRequest.resolve(result);
  });

  ipcMain.handle("select-image-folder", async (event) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "이미지 폴더 선택",
      properties: ["openDirectory"]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const folderPaths = result.filePaths;
    const collected = await collectImagesFromFolders(folderPaths, (progress) => {
      event.sender.send("image-folder-load-progress", progress);
    });

    if (collected.folderPaths.length === 0 && collected.failedFolderPaths.length > 0) {
      return null;
    }

    return { folderPath: folderPaths[0], folderPaths: collected.folderPaths, files: collected.files, failedFolderPaths: collected.failedFolderPaths };
  });

  ipcMain.handle("select-image-folders", async (event) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "여러 이미지 폴더 선택",
      properties: ["openDirectory", "multiSelections"]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const folderPaths = result.filePaths;
    const collected = await collectImagesFromFolders(folderPaths, (progress) => {
      event.sender.send("image-folder-load-progress", progress);
    });

    if (collected.folderPaths.length === 0 && collected.failedFolderPaths.length > 0) {
      return null;
    }

    return { folderPath: collected.folderPaths[0] || folderPaths[0], folderPaths: collected.folderPaths, files: collected.files, failedFolderPaths: collected.failedFolderPaths };
  });

  ipcMain.handle("load-image-folder", async (event, folderPathValue) => {
    const folderPaths = Array.isArray(folderPathValue)
      ? folderPathValue.filter(Boolean)
      : folderPathValue
      ? [folderPathValue]
      : [];

    if (folderPaths.length === 0) {
      return null;
    }

    const collected = await collectImagesFromFolders(folderPaths, (progress) => {
      event.sender.send("image-folder-load-progress", progress);
    });

    if (collected.folderPaths.length === 0 && collected.failedFolderPaths.length > 0) {
      return null;
    }

    return { folderPath: collected.folderPaths[0] || folderPaths[0], folderPaths: collected.folderPaths, files: collected.files, failedFolderPaths: collected.failedFolderPaths };
  });

  ipcMain.handle("read-file-buffer", async (_event, filePath) => {
    const buffer = await fs.readFile(filePath);
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  });

  ipcMain.handle("hash-file", async (_event, filePath) => {
    const buffer = await fs.readFile(filePath);
    return crypto.createHash("sha256").update(buffer).digest("hex");
  });

  ipcMain.handle("get-metadata-cache", async (_event, file) => {
    return metadataCache[getFileCacheKey(file)] || getScanCacheIndexStatus(file).metadata?.value || null;
  });

  ipcMain.handle("get-metadata-cache-batch", async (_event, files) => {
    if (!Array.isArray(files)) {
      return [];
    }

    return files.map((file) => ({
      path: file?.path || "",
      size: file?.size || 0,
      lastModified: file?.lastModified || 0,
      value: metadataCache[getFileCacheKey(file)] || getScanCacheIndexStatus(file).metadata?.value || null
    }));
  });

  ipcMain.handle("set-metadata-cache", async (_event, file, value) => {
    metadataCache[getFileCacheKey(file)] = value;
    setScanCacheMetadataEntry(file, value);
    scheduleMetadataCacheSave();
    return true;
  });

  ipcMain.handle("clear-metadata-cache", async () => {
    metadataCache = {};
    Object.values(scanCacheIndex.items || {}).forEach((item) => {
      if (item && typeof item === "object") {
        delete item.metadata;
      }
    });
    scheduleScanCacheIndexSave();
    await saveMetadataCache();
    return true;
  });

  ipcMain.handle("get-scan-cache-index-batch", async (_event, files) => {
    if (!Array.isArray(files)) {
      return [];
    }

    const itemByPath = new Map();
    Object.values(scanCacheIndex.items || {}).forEach((item) => {
      if (item?.filePath && !itemByPath.has(item.filePath)) {
        itemByPath.set(item.filePath, item);
      }
    });

    return files.map((file) => getScanCacheIndexStatus(file, itemByPath));
  });

  ipcMain.handle("set-scan-cache-dimensions", async (_event, file, dimensions) => {
    return setScanCacheDimensionEntry(file, dimensions, dimensions?.source || "renderer");
  });

  ipcMain.handle("get-thumbnail-path", async (_event, file) => {
    return createThumbnail(file);
  });

  ipcMain.handle("get-thumbnail-cache-status-batch", async (_event, files) => {
    if (!Array.isArray(files)) {
      return [];
    }

    return files.map((file) => {
      const status = getThumbnailCacheStatus(file);

      return {
        path: file?.path || "",
        size: file?.size || 0,
        lastModified: file?.lastModified || 0,
        ok: status.ok,
        status: status.status,
        reason: status.reason,
        cachePath: status.ok ? status.cachePath : "",
        expectedPath: status.cachePath || "",
        cacheKey: status.cacheKey || "",
        dimensions: status.dimensions || null
      };
    });
  });

  ipcMain.handle("get-image-dimensions", async (_event, file) => {
    const filePath = String(file?.path || "");

    if (!filePath || !path.isAbsolute(filePath)) {
      return { ok: false, reason: "missing-path" };
    }

    if (!imageExtensions.has(path.extname(filePath).toLowerCase())) {
      return { ok: false, reason: "unsupported-extension" };
    }

    if (!fss.existsSync(filePath) || !fss.statSync(filePath).isFile()) {
      return { ok: false, reason: "missing-file" };
    }

    const image = nativeImage.createFromPath(filePath);

    if (image.isEmpty()) {
      return { ok: false, reason: "empty-image" };
    }

    const size = image.getSize();

    if (!size.width || !size.height) {
      return { ok: false, reason: "invalid-size" };
    }

    setScanCacheDimensionEntry(file, size, "native-image");

    return {
      ok: true,
      width: size.width,
      height: size.height,
      source: "native-image"
    };
  });

  ipcMain.handle("clear-thumbnail-cache", async () => {
    await fs.rm(getThumbnailDir(), { recursive: true, force: true });
    thumbnailCacheManifest = { version: thumbnailCacheVersion, items: {} };
    await saveThumbnailManifest();
    return true;
  });

  ipcMain.handle("clear-mobile-preview-cache", async () => {
    await fs.rm(getMobilePreviewDir(), { recursive: true, force: true });
    return true;
  });

  ipcMain.handle("open-file-location", async (_event, filePath) => {
    if (!filePath) {
      return false;
    }

    shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle("copy-image", async (_event, filePath) => {
    if (!filePath) {
      return false;
    }

    const image = nativeImage.createFromPath(filePath);

    if (image.isEmpty()) {
      return false;
    }

    clipboard.writeImage(image);
    return true;
  });

  ipcMain.on("start-native-file-drag", (event, payload = {}) => {
    try {
      const filePath = String(payload.filePath || "");
      const thumbnailPath = String(payload.thumbnailPath || "");

      if (!filePath || !path.isAbsolute(filePath)) {
        sendNativeFileDragError(event.sender, "원본 파일 경로를 찾지 못했어요.");
        return;
      }

      if (!imageExtensions.has(path.extname(filePath).toLowerCase())) {
        sendNativeFileDragError(event.sender, "지원하지 않는 이미지 파일입니다.");
        return;
      }

      if (!fss.existsSync(filePath) || !fss.statSync(filePath).isFile()) {
        sendNativeFileDragError(event.sender, "원본 파일이 없거나 접근할 수 없어요.");
        return;
      }

      event.sender.startDrag({
        file: filePath,
        icon: getNativeDragIcon(filePath, thumbnailPath)
      });
    } catch (error) {
      sendNativeFileDragError(event.sender, "원본 파일 드래그를 시작하지 못했어요.");
    }
  });

  ipcMain.handle("start-mobile-share", async (_event, files, expireHours = 1, requestedToken = "") => {
    cleanupMobileShareSessions();

    const shareFiles = Array.isArray(files)
      ? files
        .filter((file) => file?.path && imageExtensions.has(path.extname(file.path).toLowerCase()))
        .map((file) => ({
          name: file.name || path.basename(file.path),
          path: file.path,
          imageId: String(file.imageId || ""),
          size: Number(file.size || 0),
          lastModified: Number(file.lastModified || 0)
        }))
      : [];

    if (shareFiles.length === 0) {
      return { ok: false, error: "공유할 원본 이미지 파일이 없어요." };
    }

    let port;

    try {
      port = await ensureMobileShareServer();
    } catch (error) {
      if (mobileShareServer) {
        mobileShareServer.close();
      }
      mobileShareServer = null;
      mobileSharePort = null;
      return {
        ok: false,
        error: error?.code === "EADDRINUSE"
          ? `모바일 서버 포트 ${mobileShareDefaultPort}를 이미 다른 프로그램이 사용 중입니다.`
          : "모바일 서버를 시작하지 못했어요."
      };
    }

    const normalizedRequestedToken = String(requestedToken || "");
    const token = /^[a-zA-Z0-9_-]{16,96}$/.test(normalizedRequestedToken)
      ? normalizedRequestedToken
      : crypto.randomBytes(16).toString("hex");
    const expiresAt = getMobileShareExpiresAt(expireHours);
    latestMobileShareToken = token;
    mobileShareSessions.set(token, {
      files: shareFiles,
      createdAt: Date.now(),
      expiresAt
    });

    const baseUrls = buildMobileShareUrls(port, token);

    return {
      ok: true,
      token,
      count: shareFiles.length,
      port,
      expiresAt,
      sessionCount: mobileShareSessions.size,
      urls: baseUrls
    };
  });

  ipcMain.handle("get-mobile-share-status", async () => {
    return getMobileShareStatus();
  });

  ipcMain.handle("stop-mobile-share", async () => {
    await stopMobileShareServer();
    return getMobileShareStatus();
  });

  ipcMain.handle("send-discord-webhook", async (_event, webhookUrl, files) => {
    try {
      return await sendDiscordWebhookFiles(webhookUrl, files);
    } catch (error) {
      return {
        ok: false,
        sent: 0,
        error: error.message || "Discord 전송에 실패했어요."
      };
    }
  });

  ipcMain.handle("send-discord-message", async (_event, webhookUrl, content) => {
    try {
      await postDiscordMessage(webhookUrl, content);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error.message || "Discord 링크 전송에 실패했어요."
      };
    }
  });

  ipcMain.handle("trash-files", async (_event, filePaths) => {
    if (previewNext) {
      return { deleted: 0, error: "Next 미리보기에서는 원본을 휴지통에 보낼 수 없어요." };
    }
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return { deleted: 0 };
    }

    let deleted = 0;

    for (const filePath of filePaths) {
      try {
        await shell.trashItem(filePath);
        deleted += 1;
      } catch {
        // Keep going so one locked/missing file does not stop the whole batch.
      }
    }

    return { deleted };
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      focusMainWindow();
    }
  });
});
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  flushThumbnailManifestSync();
  flushScanCacheIndexSync();

  if (mobileShareCleanupTimer) {
    clearInterval(mobileShareCleanupTimer);
    mobileShareCleanupTimer = null;
  }

  if (mobileShareServer) {
    mobileShareServer.close();
    mobileShareServer = null;
    mobileSharePort = null;
  }
});

