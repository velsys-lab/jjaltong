const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("imageTool", {
  getAppVersion() {
    return ipcRenderer.invoke("get-app-version");
  },

  getPathForFile(file) {
    return webUtils.getPathForFile(file);
  },

  openFileLocation(filePath) {
    return ipcRenderer.invoke("open-file-location", filePath);
  },

  selectImageFolder() {
    return ipcRenderer.invoke("select-image-folder");
  },

  selectImageFolders() {
    return ipcRenderer.invoke("select-image-folders");
  },

  onImageFolderLoadProgress(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("image-folder-load-progress", listener);
    return () => ipcRenderer.removeListener("image-folder-load-progress", listener);
  },

  loadImageFolder(folderPath) {
    return ipcRenderer.invoke("load-image-folder", folderPath);
  },

  readFileBuffer(filePath) {
    return ipcRenderer.invoke("read-file-buffer", filePath);
  },

  hashFile(filePath) {
    return ipcRenderer.invoke("hash-file", filePath);
  },

  getMetadataCache(file) {
    return ipcRenderer.invoke("get-metadata-cache", file);
  },

  getMetadataCacheBatch(files) {
    return ipcRenderer.invoke("get-metadata-cache-batch", files);
  },

  setMetadataCache(file, value) {
    return ipcRenderer.invoke("set-metadata-cache", file, value);
  },

  clearMetadataCache() {
    return ipcRenderer.invoke("clear-metadata-cache");
  },

  getScanCacheIndexBatch(files) {
    return ipcRenderer.invoke("get-scan-cache-index-batch", files);
  },

  setScanCacheDimensions(file, dimensions) {
    return ipcRenderer.invoke("set-scan-cache-dimensions", file, dimensions);
  },

  getThumbnailPath(file) {
    return ipcRenderer.invoke("get-thumbnail-path", file);
  },

  getThumbnailCacheStatusBatch(files) {
    return ipcRenderer.invoke("get-thumbnail-cache-status-batch", files);
  },

  getImageDimensions(file) {
    return ipcRenderer.invoke("get-image-dimensions", file);
  },

  clearThumbnailCache() {
    return ipcRenderer.invoke("clear-thumbnail-cache");
  },

  clearMobilePreviewCache() {
    return ipcRenderer.invoke("clear-mobile-preview-cache");
  },

  copyImage(filePath) {
    return ipcRenderer.invoke("copy-image", filePath);
  },

  startNativeFileDrag(filePathOrPayload, iconPath = "") {
    const payload = typeof filePathOrPayload === "string"
      ? { filePath: filePathOrPayload, thumbnailPath: iconPath }
      : filePathOrPayload;
    ipcRenderer.send("start-native-file-drag", payload);
  },

  onNativeFileDragError(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, message) => callback(message);
    ipcRenderer.on("native-file-drag-error", listener);
    return () => ipcRenderer.removeListener("native-file-drag-error", listener);
  },

  startMobileShare(files, expireHours, token = "") {
    return ipcRenderer.invoke("start-mobile-share", files, expireHours, token);
  },

  getMobileShareStatus() {
    return ipcRenderer.invoke("get-mobile-share-status");
  },

  stopMobileShare() {
    return ipcRenderer.invoke("stop-mobile-share");
  },

  onMobileApiRequest(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, message) => callback(message);
    ipcRenderer.on("mobile-api-request", listener);
    return () => ipcRenderer.removeListener("mobile-api-request", listener);
  },

  sendMobileApiResponse(requestId, result) {
    ipcRenderer.send("mobile-api-response", requestId, result);
  },

  sendDiscordWebhook(webhookUrl, files) {
    return ipcRenderer.invoke("send-discord-webhook", webhookUrl, files);
  },

  sendDiscordMessage(webhookUrl, content) {
    return ipcRenderer.invoke("send-discord-message", webhookUrl, content);
  },

  trashFiles(filePaths) {
    return ipcRenderer.invoke("trash-files", filePaths);
  }
});
