const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  net,
  Menu,
  screen,
  protocol,
} = require("electron");
const { createArcViewer } = require("./arc-viewer.cjs");
const path = require("node:path");
const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
let win,
  engine,
  quitting = false;
const root = app.isPackaged
  ? path.resolve(path.dirname(process.execPath), "..")
  : path.resolve(__dirname, "../../..");
const dataDir = path.join(root, app.isPackaged ? "用户数据" : "开发数据");
const viewer = createArcViewer(path.join(root, "程序", "resources", "ArcViewer"));
protocol.registerSchemesAsPrivileged([{
  scheme: "beatspider-viewer",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);
// Keep Chromium's caches and localStorage together, away from business data.
require("node:fs").mkdirSync(path.join(dataDir, "界面状态"), {
  recursive: true,
});
app.setName("BeatSpider 新版");
app.setPath("userData", path.join(dataDir, "界面状态"));
app.commandLine.appendSwitch("force-renderer-accessibility");
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

async function pick(args = {}) {
  if (args.save) {
    const folder = path.join(
      root,
      args.kind === "zip" ? "歌曲" : app.isPackaged ? "用户数据" : "开发数据",
      args.kind === "config"
        ? "筛选方案"
        : ["cache", "snapshot"].includes(args.kind)
          ? "缓存"
          : args.kind === "zip"
            ? "导出曲包"
            : "歌单",
    );
    await fs.mkdir(folder, { recursive: true });
    let playlistName = "我的歌单";
    if (args.playlistTitle) {
      const { safeName } = await import("../core/library.mjs");
      playlistName = safeName(args.playlistTitle);
    }
    const result = await dialog.showSaveDialog(win, {
      title: args.title || "保存文件",
      defaultPath:
        args.defaultPath ||
        path.join(
          folder,
          args.kind === "config"
            ? "我的筛选配置.brset"
            : args.kind === "snapshot" ? "歌曲元数据.bssnap"
            : args.kind === "cache"
              ? "歌曲数据缓存.json"
              : args.kind === "zip"
                ? "我的曲包.zip"
                : playlistName + (args.kind === "hashes" ? ".txt" : ".bplist"),
        ),
      filters: [
        {
          name:
            args.kind === "config"
              ? "筛选配置"
              : args.kind === "snapshot" ? "BeatSpider 快照"
              : args.kind === "cache"
                ? "数据缓存"
                : args.kind === "zip"
                  ? "ZIP 曲包"
                  : args.kind === "hashes" ? "Hash 清单" : "Beat Saber 歌单",
          extensions: [
            args.kind === "config"
              ? "brset"
              : args.kind === "snapshot" ? "bssnap"
              : args.kind === "cache"
                ? "json"
                : args.kind === "zip"
                  ? "zip"
                  : args.kind === "hashes" ? "txt" : "bplist",
          ],
        },
      ],
      properties: ["showOverwriteConfirmation"],
    });
    return result.canceled ? null : result.filePath;
  }
  const folder = args.kind === "folder";
  const multiple = (folder || args.kind === "playlist") && args.multiple === true;
  const result = await dialog.showOpenDialog(win, {
    title: args.title || (folder ? "选择文件夹" : "选择文件"),
    defaultPath: args.defaultPath || root,
    properties: multiple
      ? [folder ? "openDirectory" : "openFile", "multiSelections"]
      : folder
        ? ["openDirectory", "createDirectory"]
        : ["openFile"],
    filters: folder
      ? undefined
      : [
          {
            name:
              args.kind === "playlist"
                ? "Beat Saber 歌单"
                : "歌曲列表 / 配置 / 缓存",
            extensions:
              args.kind === "playlist"
                ? ["bplist", "json"]
                : args.kind === "config"
                  ? ["brset", "json"]
                  : ["bplist", "json", "brset", "bssnap"],
          },
        ],
  });
  return result.canceled
    ? null
    : multiple
      ? result.filePaths
      : result.filePaths[0];
}
async function dispatch(method, args = {}) {
  switch (method) {
    case "init":
      return engine.snapshot();
    case "pick":
      return pick(args);
    case "scan":
      return engine.summarizeScan(await engine.scan(args.folders ?? args.folder));
    case "libraryPage":
      return engine.libraryView.page(args);
    case "librarySelected":
      return engine.libraryView.selected(args.ids);
    case "libraryVersions":
      return engine.libraryView.versions(args.refs);
    case "localCover":
      return engine.localCover(args.id, args.hash);
    case "maintainSnapshot":
      return engine.maintainSnapshot(args);
    case "cancelSnapshot":
      engine.snapshotController?.abort();
      return true;
    case "previewSong":
      return engine.previewSong(args);
    case "prepareViewer":
      return viewer.prepare(engine.previewSource(args));
    case "releaseViewer":
      return viewer.release(args.token);
    case "deleteLibrarySongs": {
      const result = await engine.deleteLibrarySongs(
        args.selections,
        (file) => shell.trashItem(file),
        async ({ targets, count }) => {
          const zips = targets.filter((s) => s.type === "zip").length;
          const paths = targets.slice(0, 4).map((s) => s.path);
          if (targets.length > paths.length)
            paths.push(`另有 ${targets.length - paths.length} 份`);
          const choice = await dialog.showMessageBox(win, {
            type: "warning",
            title: "删除本地歌曲",
            message: `将所选 ${count} 首歌曲的 ${targets.length} 份本地文件移到回收站？`,
            detail:
              `${zips} 个 ZIP、${targets.length - zips} 个完整歌曲文件夹。\n` +
              "歌单文件会保留。删除最后一份副本后，这首歌将无法在本地播放。\n\n" +
              paths.join("\n"),
            buttons: ["取消", "移到回收站"],
            defaultId: 0,
            cancelId: 0,
          });
          return choice.response === 1;
        },
      );
      if (result?.library) result.library = engine.summarizeScan(result.library);
      return result;
    }
    case "revealSong": {
      const known = engine.library.some((song) =>
        song.localSources?.some((source) => source.path === args.path),
      );
      if (!known) throw new Error("该位置不在当前曲库中，请重新扫描");
      try {
        await fs.access(args.path);
      } catch {
        throw new Error("歌曲已移动或无法访问，请重新扫描曲库");
      }
      shell.showItemInFolder(args.path);
      return true;
    }
    case "search":
      return engine.search(args);
    case "cancelSearch":
      return engine.cancelSearch();
    case "enqueue":
      return engine.enqueue(args.ids, args.options);
    case "queue":
      return engine.controlQueue(args.action);
    case "settings":
      return engine.saveSettings(args);
    case "listPlaylists":
      return engine.listPlaylists();
    case "addToPlaylist":
      return engine.addToPlaylist(args);
    case "movePlaylistSongs":
      return engine.movePlaylistSongs(args);
    case "importPlaylist":
      return engine.importPlaylist(args.file);
    case "savePlaylist":
      return engine.savePlaylist(args);
    case "renamePlaylist":
      return engine.renamePlaylist(args);
    case "deletePlaylist": {
      const result = await dialog.showMessageBox(win, {
        type: "warning",
        title: "删除歌单",
        message: `将《${path.basename(args.file)}》移到回收站？`,
        detail:
          `${args.file}\n\n只移除这个歌单文件，歌曲和其他歌单都会保留。` +
          (args.dirty ? "\n未保存的修改将保留在当前草稿中。" : ""),
        buttons: ["取消", "移到回收站"],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response !== 1) return false;
      return engine.deletePlaylist(args, (file) => shell.trashItem(file));
    }
    case "exportPlaylist":
      if (args.format) return engine.exportReviewed(args);
      return engine.trackPlaylistWrite(
        await engine.exportPlaylist(args.ids, args.file, args.details),
      );
    case "configLoad":
      return engine.loadConfig(args.file);
    case "configSave":
      return engine.saveConfig(args.config, args.file);
    case "cacheExport":
      return engine.exportCache(args.file, { share: !!args.share });
    case "sample":
      return engine.sample(args.input, args.mapping);
    case "completeReferences":
      return engine.completeReferences(args.songs);
    case "cacheInspect":
      return engine.inspectCache(args.input, args.mapping);
    case "cacheConfirm":
      return engine.confirmCache(args.token);
    case "cacheDiscard":
      engine.pendingCache = null;
      return true;
    case "enrich":
      return engine.enrich(args.ids);
    case "unpack":
      return engine.unpack(args.ids, args.output);
    case "pack": {
      const { zipDirectory } = await import("../core/library.mjs");
      await zipDirectory(args.folder, args.file);
      return args.file;
    }
    case "visionToken":
      engine.visionToken = String(args.token || "");
      return true;
    case "openFolder": {
      const job = engine.queue.find((j) => j.id === args.extractionJob);
      const p = job?.extract
        ? engine.jobExtractionPath(job)
        : args.path || engine.settings.output;
      await fs.access(p);
      return shell.openPath(p);
    }
    case "external": {
      const u = new URL(args.url);
      if (u.protocol !== "https:") throw new Error("只支持 HTTPS 链接");
      return shell.openExternal(u.toString());
    }
    case "legacy": {
      const names = {
        spider: "BeatSpider.exe",
        cache: "BeatCacher.exe",
        playlist: "Beat-Saber-Song-Folder-Manager.exe",
      };
      if (!names[args.tool]) throw new Error("未知工具");
      const cwd = path.join(root, "程序", "兼容工具");
      const executable = path.join(cwd, names[args.tool]);
      await fs.access(executable);
      return new Promise((resolve, reject) => {
        const child = spawn(executable, [], {
          cwd,
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.once("error", () =>
          reject(new Error("无法启动兼容工具，请检查文件是否完整")),
        );
        child.once("spawn", () => {
          child.unref();
          resolve(true);
        });
      });
    }
    case "presets": {
      const dir = path.join(root, "程序", "兼容工具", "Settings");
      try {
        return (await fs.readdir(dir))
          .filter((n) => n.endsWith(".brset"))
          .map((name) => ({
            name: name.slice(0, -6),
            file: path.join(dir, name),
          }));
      } catch {
        return [];
      }
    }
    default:
      throw new Error("不支持的操作");
  }
}
app.whenReady().then(async () => {
  try {
    protocol.handle("beatspider-viewer", viewer.handle);
    const { Engine } = await import("../core/engine.mjs");
    engine = new Engine({
      root,
      dataDir,
      fetcher: (...args) => net.fetch(...args),
    });
    await engine.init();
    const workArea = screen.getPrimaryDisplay().workArea;
    win = new BrowserWindow({
      width: Math.min(1380, workArea.width),
      height: Math.min(940, workArea.height),
      minWidth: Math.min(1080, workArea.width),
      minHeight: Math.min(740, workArea.height),
      center: true,
      title: "BeatSpider 新版 · 歌曲助手",
      backgroundColor: "#f5f7f8",
      show: false,
      autoHideMenuBar: true,
      icon: path.join(__dirname, "../renderer/assets/icon.png"),
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    Menu.setApplicationMenu(null);
    engine.on("event", (value) => {
      if (win && !win.isDestroyed())
        win.webContents.send("engine:event", value);
    });
    ipcMain.handle("engine:invoke", async (event, method, args) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw new Error("未授权的窗口");
      try {
        return { ok: true, value: await dispatch(method, args) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) viewer.release();
    });
    win.webContents.on("will-frame-navigate", (event) => {
      if (!event.isMainFrame && !event.url.startsWith("beatspider-viewer://player/index.html?"))
        event.preventDefault();
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (
        url !==
        pathToFileURL(path.join(__dirname, "../renderer/index.html")).href
      )
        event.preventDefault();
    });
    win.once("ready-to-show", () => win.show());
    win.on("close", (event) => {
      if (!quitting) {
        event.preventDefault();
        app.quit();
      }
    });
    win.webContents.on("render-process-gone", () =>
      dialog.showErrorBox(
        "界面意外关闭",
        "请重新启动软件。下载记录保存在“用户数据”文件夹中。",
      ),
    );
    await win.loadFile(path.join(__dirname, "../renderer/index.html"));
  } catch (e) {
    dialog.showErrorBox(
      "启动失败",
      e.message + "\n请确认新版所在目录可写，并保留完整的程序文件夹。",
    );
    app.quit();
  }
});
app.on("before-quit", (event) => {
  if (quitting || !engine) return;
  event.preventDefault();
  if (engine.active > 0) {
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["继续下载", "退出，下次重试未完成项"],
      defaultId: 0,
      cancelId: 0,
      title: "仍有歌曲正在下载",
      message:
        "现在退出会中断当前文件。未完成任务会保留，下次启动后点击“继续下载”即可重新下载。",
    });
    if (choice === 0) return;
  }
  quitting = true;
  engine.flush().finally(() => app.quit());
});
app.on("window-all-closed", () => app.quit());
