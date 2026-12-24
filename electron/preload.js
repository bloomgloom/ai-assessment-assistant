const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assessmentDesktop', {
  platform: process.platform,
  setWorkspaceMinimumWidth: (width) => ipcRenderer.send('workspace-minimum-width', width),
  setDisplaySleepPrevention: (enabled) => ipcRenderer.invoke('display-sleep-prevention', Boolean(enabled)),
  saveFile: (filename, data) => ipcRenderer.invoke('save-file', { filename, data }),
  openFiles: (options) => ipcRenderer.invoke('open-files', options),
  linkLessonSources: () => ipcRenderer.invoke('link-lesson-sources'),
  openDirectory: () => ipcRenderer.invoke('open-directory'),
});
