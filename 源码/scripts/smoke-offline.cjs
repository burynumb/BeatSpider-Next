// Isolated renderer + real preload and engine. No user profile, game files or network.
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
// Only remove Chromium's temporary profile after its process has exited.
if (!process.versions.electron) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "BeatSpider-smoke-"));
  try {
    const result = require("node:child_process").spawnSync(require("electron"), [__filename, temp, ...process.argv.slice(2)], {
      windowsHide: true, stdio: "inherit", timeout: 30000,
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith("BeatSpider-smoke-"))
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const temp = process.argv[2];
assert.equal(path.dirname(temp), os.tmpdir());
assert(path.basename(temp).startsWith("BeatSpider-smoke-"));
app.setPath("userData", temp);
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

async function run() {
  const archive = process.argv.find(arg => arg.endsWith(".asar"));
  const src = archive ? path.resolve(archive,"src") : path.resolve(__dirname,"../src");
  const { Engine } = await import(require("node:url").pathToFileURL(path.join(src,"core/engine.mjs")));
  const { mapFixture, writeSong, songFiles } = await import("../test/helpers.mjs");
  const engine = new Engine({
    root: path.join(temp, "root"),
    dataDir: path.join(temp, "data"),
    fetcher() { throw Error("意外网络请求"); },
  });
  await engine.init();
  const version = require("../package.json").version;
  assert.equal(engine.snapshot().version, version);
  const input = path.join(temp, "sample.json");
  const maps = ["a", "b", "c", "d"].map((id, i) => {
    const m = mapFixture({ id, tags: [i < 2 ? "anime" : "tech"] });
    m.versions[0].hash = id.repeat(40);
    m.versions[0].diffs[0].nps = i % 2 ? 7 : 3;
    return m;
  });
  fs.writeFileSync(input, JSON.stringify({ docs: maps }));
  const win = new BrowserWindow({
    show: false, width: 1200, height: 820,
    webPreferences: {
      preload: path.join(src, "desktop/preload.cjs"),
      backgroundThrottling: false, sandbox: true, contextIsolation: true,
    },
  });
  const errors = [];
  win.webContents.session.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},
    (_, callback) => { errors.push("意外联网"); callback({cancel:true}); });
  win.webContents.on("console-message", (d) => {
    if (d.level === "error") errors.push(d.message);
  });
  const library = path.join(temp, "曲库");
  const files = songFiles();
  files["封面.png"] = fs.readFileSync(path.join(__dirname, "../src/renderer/assets/icon.png"));
  await writeSong(library, { files });
  let covers = 0;
  const handlers = {
    init: () => engine.snapshot(),
    scan: async (q) => engine.summarizeScan(await engine.scan(q?.folders)),
    libraryPage: (q) => engine.libraryView.page(q),
    libraryVersions: ({refs}) => engine.libraryView.versions(refs),
    localCover: ({id,hash}) => { covers++; return engine.localCover(id,hash); },
    maintainSnapshot: (options) => engine.maintainSnapshot(options),
    presets: () => [],
    search: (q) => engine.search(q),
    sample: (q) => engine.sample(q.input, q.mapping),
    pick: ({kind}) => kind === "folder" ? [library] : path.join(temp, kind === "snapshot" ? "test.bssnap" : "review.bplist"),
    exportPlaylist: (q) => engine.exportReviewed(q),
    cacheInspect: ({input}) => engine.inspectCache(input),
    cacheDiscard: () => { engine.pendingCache = null; },
    listPlaylists: () => engine.listPlaylists(),
  };
  ipcMain.handle("engine:invoke", async (_, method, args) => {
    try { return {ok:true,value:await handlers[method](args)}; }
    catch (e) { errors.push(method + " " + e.message); return {ok:false,error:e.message}; }
  });
  try {
    const { buildWeb } = await import("./build-web.mjs");
    const webFile = path.join(temp, "离线筛选.html");
    const playlist = path.join(temp, "网页导出.bplist");
    fs.writeFileSync(webFile, await buildWeb());
    const browser = new BrowserWindow({ show:false, webPreferences:{
      backgroundThrottling:false, sandbox:true, contextIsolation:true, nodeIntegration:false,
    }});
    try {
      browser.webContents.on("console-message", (d) => {
        if (d.level === "error") errors.push(d.message);
      });
      await browser.loadFile(webFile);
      const downloaded = new Promise(resolve => browser.webContents.session.once("will-download", (_,item) => {
        item.setSavePath(playlist);
        item.once("done", (_,state) => resolve(state));
      }));
      const result = await browser.webContents.executeJavaScript(`(async () => {
        if (window.beatspider || window.require) throw Error("unexpected bridge");
        const el = id => document.getElementById(id);
        el("example").click();
        for (let i=0;i<150 && el("controls").disabled;i++) await new Promise(r=>setTimeout(r,30));
        if(!el("download").hidden || !el("status").textContent.includes("示例中") || !el("summary").textContent.includes("去重后 2 首"))
          throw Error(el("status").textContent);
        const dt = new DataTransfer();
        dt.items.add(new File([${JSON.stringify(JSON.stringify({docs:maps}))}], "练习🎵.json", { type:"application/json" }));
        el("metadata").files = dt.files;
        el("metadata").dispatchEvent(new Event("change"));
        el("run").click();
        for(let i=0;i<150;i++) {
          if(!el("controls").disabled && !el("download").hidden && el("source").textContent.includes("练习🎵.json")) {
            el("download").click();
            return el("summary").textContent;
          }
          await new Promise(r=>setTimeout(r,30));
        }
        throw Error(el("status").textContent);
      })()`, true);
      assert.equal(await Promise.race([downloaded,new Promise(r=>setTimeout(r,5000))]),"completed");
      const opened = await engine.importPlaylist(playlist);
      assert.deepEqual(opened.songs.map(s=>[s.id,s.hash]),["a","d"].map(id=>[id,id.repeat(40)]));
      assert.deepEqual(errors,[]);
      console.log("PASS web worker → desktop",result);
    } finally { browser.destroy(); }
    if (process.argv.includes("--web-only")) return;
    await win.loadFile(path.join(src, "renderer/index.html"));
    const check = await win.webContents.executeJavaScript(`(async()=>{
      const el = id => document.getElementById(id);
      const wait = async fn => {
        for (let i=0;i<150;i++) {
          if(fn())return;
          await new Promise(r=>setTimeout(r,30));
        }
        throw Error(String(fn)+" "+el("statusMessage").textContent+" "+el("toast").textContent);
      };
      await wait(()=>el("legacyPreset").options.length);
      const expect=(ok,why)=>{if(!ok)throw Error(why)};
      const pick=(id,value)=>{el(id).value=value;el(id).dispatchEvent(new Event("change"))};
      const chosen=()=>[...el("practiceBody").querySelectorAll("input:checked")].map(n=>n.value).join("");
      expect(el("guideWelcome").offsetHeight,"首次导引");
      const badge=document.querySelector(".sidebar-version");
      expect(badge.textContent.includes(${JSON.stringify(version)}) && badge.textContent.includes("不稳定"),"版本与风险提示");
      badge.querySelector("button").click();
      expect(document.querySelector(".guide-release-note").offsetHeight,"查看新增功能的使用提醒");
      document.querySelector(".nav-item[data-page=discover]").click();
      el("sourceInput").value="保留我的来源";
      el("guideWelcome").querySelector("button").click();
      expect(el("practiceDialog").open && el("practiceBack").disabled,"打开练习");
      pick("practiceLimit","7");
      el("practiceNext").click();
      expect(chosen()==="abd","放宽后入选 A、B、D");
      el("practiceBack").click();
      pick("practiceLimit","4");
      el("practiceNext").click();
      expect(chosen()==="ad","默认入选 A、D");
      const [a,d]=el("practiceBody").querySelectorAll("input");
      a.click();d.click();
      expect(el("practiceNext").disabled,"空选禁止继续");
      d.click();el("practiceNext").click();
      expect(el("practiceContent").textContent.includes("测试曲 D"),"歌单格式");
      pick("practiceFormat","hashes");
      expect(el("practiceContent").textContent==="D".repeat(40),"只导出勾选的 D");
      el("practiceBack").click();
      expect(chosen()==="d","返回保留自选");
      el("practiceNext").click();el("practiceNext").click();
      expect(!el("practiceDialog").open && !el("guideWelcome").offsetHeight &&
        el("sourceInput").value==="保留我的来源","练习与实际工作隔离");
      document.querySelector("[data-start-guide]").click();
      expect(el("practiceLimit").value==="4","再次练习从头开始");
      el("exitPractice").click();
      document.querySelector("[data-start-guide]").click();
      el("practiceHelp").click();
      expect(el("guideTopics").offsetHeight,"使用指南");
      const locate=text=>[...el("guideTopics").querySelectorAll("button")].find(b=>b.textContent.includes(text)).click();
      const help=()=>document.querySelector("button[data-page=help]").click();
      locate("导出歌单");
      expect(el("findSongs").classList.contains("guide-target"),"查找前引导先查歌");
      help();
      locate("映射字段");
      expect(el("browseSource").classList.contains("guide-target") && el("browseSource").offsetHeight,"指引选择缓存");
      document.querySelector('[data-source=online]').click();
      expect(el("sourceInput").value==="保留我的来源","保留原来源");
      document.querySelector('[data-source=cache]').click();
      el("sourceInput").value=${JSON.stringify(input)};
      el("inspectCache").click();
      await wait(()=>el("cacheDialog").open);
      el("cacheDialog").querySelector('[value=preview]').click();
      await wait(()=>!el("cacheDialog").open);
      await new Promise(r=>setTimeout(r,100));
      el("maxResults").value=2;
      const results=()=>[...document.querySelectorAll('[data-select=results]')];
      el("findSongs").click();
      await wait(()=>results().length===2);
      help();locate("查找结果");
      expect(el("continueSearch").classList.contains("guide-target"),"定位续查");
      help();locate("导出歌单");
      expect(el("selectAllResults").classList.contains("guide-target"),"未选歌引导先勾选");
      results()[0].click();
      el("continueSearch").click();
      await wait(()=>results().length===4);
      const check = {ids:results().map(x=>x.dataset.id),selected:results()[0].checked};
      help();
      locate("导出歌单");
      expect(el("exportResults").offsetHeight && results()[0].checked,"定位导出不清空勾选");
      el("comparePlaylist").click();
      expect(el("compareHint").offsetHeight,"比较操作提示");
      el("comparePlaylist").click();
      const button = text => [...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent.trim()===text);
      el("editMapping").click();
      await wait(()=>button("保存映射"));
      button("取消").click();
      el("editRule").click();
      await wait(()=>button("载入练习包"));
      button("载入练习包").click();
      button("应用组合条件").click();
      await wait(()=>el("ruleStatus").textContent.includes("练习包"));
      el("findSongs").click();
      await wait(()=>results().length===2 && results()[1].dataset.id==="d");
      el("selectAllResults").click();
      el("exportResults").click();
      await wait(()=>button("确认导出"));
      button("确认导出").click();
      await wait(()=>el("toast").textContent.includes("已导出"));
      return check;
    })()`);
    assert.deepEqual(check,{ids:["a","b","c","d"],selected:true});
    const exported = JSON.parse(fs.readFileSync(path.join(temp, "review.bplist"), "utf8"));
    assert.deepEqual(exported.songs.map(s=>s.hash), ["A".repeat(40), "D".repeat(40)]);
    assert.equal(engine.maps.size,0);
    await win.webContents.executeJavaScript(`(async()=>{
      const el=id=>document.getElementById(id);
      const wait=async fn=>{
        for(let i=0;i<140;i++){
          if(fn())return;
          await new Promise(r=>setTimeout(r,30));
        }
        throw Error(String(fn)+" "+el("statusMessage").textContent+" "+el("toast").textContent);
      };
      document.querySelector(".nav-item[data-page=library]").click();
      el("chooseLibrary").click();
      const cell=()=>document.querySelector("#page-library .song-cover");
      await wait(cell);
      cell().scrollIntoView({block:"center"});
      await wait(()=>cell()?.naturalWidth>0);
      el("refreshLibrary").click();
      await wait(()=>el("statusMessage").textContent.includes("复用 1"));
      document.querySelector(".nav-item[data-page=settings]").click();
      el("saveSnapshot").click();
      await wait(()=>el("snapshotStatus").textContent.includes("已保存 1 首"));
    })()`);
    assert.ok(covers > 0);
    assert.equal((await engine.cacheInput(path.join(temp, "test.bssnap"))).docs.length,1);
    console.log("PASS local cover, warm scan, snapshot");
    for (const action of ["skip", "reopen"]) {
      await win.loadFile(path.join(src, "renderer/index.html"));
      await win.webContents.executeJavaScript(`(async()=>{
        const el=id=>document.getElementById(id);
        for(let i=0;i<150 && !el("legacyPreset").options.length;i++)
          await new Promise(r=>setTimeout(r,30));
        if(!el("legacyPreset").options.length || el("guideWelcome").offsetHeight)
          throw Error("已完成或跳过的导引不应再次出现");
        document.querySelector("[data-start-guide]").click();
        if(!el("practiceDialog").open)throw Error("随时重开练习");
        el("exitPractice").click();
        if("${action}"==="skip") localStorage.removeItem("beatspider:guide-v1");
      })()`);
      if (action === "skip") {
        await win.loadFile(path.join(src, "renderer/index.html"));
        await win.webContents.executeJavaScript(`(async()=>{
          const el=id=>document.getElementById(id);
          for(let i=0;i<150 && !el("guideWelcome").offsetHeight;i++)
            await new Promise(r=>setTimeout(r,30));
          if(!el("guideWelcome").offsetHeight)throw Error("首次欢迎");
          el("skipWelcome").click();
        })()`);
      }
    }
    console.log("PASS guide · change filter, select, preview, locate, finish, skip and replay");
    assert.deepEqual(errors,[]);
    console.log("PASS offline renderer", check);
  } finally {
    if (errors.length) console.error(errors);
    win.destroy();
    await engine.flush();
  }
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
