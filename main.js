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

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
let metadataCache = {};
let metadataSaveTimer = null;
let mobileShareServer = null;
let mobileSharePort = null;
let latestMobileShareToken = null;
const mobileShareSessions = new Map();
const mobileShareSessionTtlMs = 60 * 60 * 1000;
let mobileShareCleanupTimer = null;
let mainWindow = null;

function getCachePath() {
  return path.join(app.getPath("userData"), "cache", "metadata.json");
}

function getThumbnailDir() {
  return path.join(app.getPath("userData"), "cache", "thumbnails");
}

function getFileCacheKey(file) {
  return `${file.path}|${file.size}|${file.lastModified}`;
}

function getThumbnailPath(file) {
  const key = crypto.createHash("sha1").update(getFileCacheKey(file)).digest("hex");
  return path.join(getThumbnailDir(), `${key}.png`);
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

function cleanupMobileShareSessions() {
  const now = Date.now();

  mobileShareSessions.forEach((session, token) => {
    const expiresAt = session?.expiresAt || (session?.createdAt ? session.createdAt + mobileShareSessionTtlMs : 0);

    if (!expiresAt || now > expiresAt) {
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
  const items = session.files.map((file, index) => {
    const name = escapeHtml(file.name);
    return `
      <article class="card">
        <a href="/s/${token}/file/${index}" target="_blank" rel="noreferrer">
          <img src="/s/${token}/file/${index}" alt="${name}" loading="lazy">
        </a>
        <div class="name">${name}</div>
        <div class="actions">
          <a href="/s/${token}/file/${index}" target="_blank" rel="noreferrer">보기</a>
          <a href="/s/${token}/download/${index}">저장</a>
          <button type="button" data-index="${index}">공유</button>
        </div>
      </article>
    `;
  }).join("");

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>모바일 이미지 공유</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Arial, sans-serif;
      background: #111318;
      color: #f2f4f8;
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
    img {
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
    .actions {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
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
  </style>
</head>
<body>
  <header>
    <h1>공유 이미지</h1>
    <div class="sub">${session.files.length}장 · 같은 Tailscale 계정의 기기에서만 쓰는 걸 권장합니다.</div>
  </header>
  <main class="grid">${items}</main>
  <script>
    document.addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-index]");
      if (!button) return;
      const index = button.dataset.index;
      const url = location.origin + "/s/${token}/file/" + index;
      const name = button.closest(".card")?.querySelector(".name")?.textContent || "image";

      try {
        const response = await fetch(url);
        const blob = await response.blob();
        const file = new File([blob], name, { type: blob.type || "image/png" });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: name });
          return;
        }

        if (navigator.share) {
          await navigator.share({ title: name, url });
          return;
        }
      } catch {}

      location.href = "/s/${token}/download/" + index;
    });
  </script>
</body>
</html>`;
}

function sendShareImage(response, session, index, download = false) {
  const file = session.files[index];

  if (!file) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const stream = fss.createReadStream(file.path);
  stream.on("error", () => {
    response.writeHead(404);
    response.end("Not found");
  });

  response.writeHead(200, {
    "Content-Type": getMimeType(file.path),
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "Cache-Control": "private, max-age=3600"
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

    if (parts.length === 0 && latestMobileShareToken) {
      response.writeHead(302, { Location: `/s/${latestMobileShareToken}` });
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

    if ((parts[2] === "file" || parts[2] === "download") && parts[3]) {
      sendShareImage(response, session, Number(parts[3]), parts[2] === "download");
      return;
    }

    response.writeHead(404);
    response.end("Not found");
  });

  mobileSharePort = await new Promise((resolve, reject) => {
    mobileShareServer.once("error", reject);
    mobileShareServer.listen(0, "0.0.0.0", () => {
      mobileShareServer.off("error", reject);
      resolve(mobileShareServer.address().port);
    });
  });

  ensureMobileShareCleanupTimer();
  return mobileSharePort;
}

async function ensureCacheDir() {
  await fs.mkdir(path.dirname(getCachePath()), { recursive: true });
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

  const thumbnailPath = getThumbnailPath(file);

  if (await pathExists(thumbnailPath)) {
    return thumbnailPath;
  }

  const image = nativeImage.createFromPath(file.path);

  if (image.isEmpty()) {
    return null;
  }

  const size = image.getSize();
  const resizeOption = size.width >= size.height ? { width: 420, quality: "good" } : { height: 420, quality: "good" };
  const thumbnail = image.resize(resizeOption);
  await fs.mkdir(getThumbnailDir(), { recursive: true });
  await fs.writeFile(thumbnailPath, thumbnail.toPNG());
  return thumbnailPath;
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
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 980,
    minHeight: 680,
    title: "짤통",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile("index.html");
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  await loadMetadataCache();

  ipcMain.handle("get-app-version", async () => {
    return app.getVersion();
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
    return metadataCache[getFileCacheKey(file)] || null;
  });

  ipcMain.handle("get-metadata-cache-batch", async (_event, files) => {
    if (!Array.isArray(files)) {
      return [];
    }

    return files.map((file) => ({
      path: file?.path || "",
      size: file?.size || 0,
      lastModified: file?.lastModified || 0,
      value: metadataCache[getFileCacheKey(file)] || null
    }));
  });

  ipcMain.handle("set-metadata-cache", async (_event, file, value) => {
    metadataCache[getFileCacheKey(file)] = value;
    scheduleMetadataCacheSave();
    return true;
  });

  ipcMain.handle("clear-metadata-cache", async () => {
    metadataCache = {};
    await saveMetadataCache();
    return true;
  });

  ipcMain.handle("get-thumbnail-path", async (_event, file) => {
    return createThumbnail(file);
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

    return {
      ok: true,
      width: size.width,
      height: size.height,
      source: "native-image"
    };
  });

  ipcMain.handle("clear-thumbnail-cache", async () => {
    await fs.rm(getThumbnailDir(), { recursive: true, force: true });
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

  ipcMain.handle("start-mobile-share", async (_event, files, expireHours = 1) => {
    cleanupMobileShareSessions();

    const shareFiles = Array.isArray(files)
      ? files
        .filter((file) => file?.path && imageExtensions.has(path.extname(file.path).toLowerCase()))
        .map((file) => ({
          name: file.name || path.basename(file.path),
          path: file.path
        }))
      : [];

    if (shareFiles.length === 0) {
      return { ok: false, error: "공유할 원본 이미지 파일이 없어요." };
    }

    const port = await ensureMobileShareServer();
    const token = crypto.randomBytes(8).toString("hex");
    const ttlHours = Math.max(1, Math.min(24, Number(expireHours) || 1));
    latestMobileShareToken = token;
    mobileShareSessions.set(token, {
      files: shareFiles,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttlHours * 60 * 60 * 1000
    });

    const baseUrls = getShareBaseUrls(port);

    return {
      ok: true,
      token,
      count: shareFiles.length,
      urls: baseUrls.map((item) => ({
        ...item,
        url: `${item.url}/s/${token}`,
        shortUrl: `${item.url}/`
      }))
    };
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
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  if (mobileShareCleanupTimer) {
    clearInterval(mobileShareCleanupTimer);
    mobileShareCleanupTimer = null;
  }
});
