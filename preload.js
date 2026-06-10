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

  getThumbnailPath(file) {
    return ipcRenderer.invoke("get-thumbnail-path", file);
  },

  clearThumbnailCache() {
    return ipcRenderer.invoke("clear-thumbnail-cache");
  },

  copyImage(filePath) {
    return ipcRenderer.invoke("copy-image", filePath);
  },

  startMobileShare(files, expireHours) {
    return ipcRenderer.invoke("start-mobile-share", files, expireHours);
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
