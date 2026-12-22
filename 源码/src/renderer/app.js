import { mountIcons, icon } from "./modules/icons.js";
import {
  escapeHTML as h,
  songsHTML,
  queueHTML,
  playlistHTML,
  detailsHTML,
  emptyHTML,
  validMedia,
} from "./modules/renderers.js";
import {
  initializeFilterForm,
  showFilters,
  readFilters,
  presetFilters,
} from "./modules/filter-form.js";
import { defaultFilters, validateFilters } from "../core/filters.mjs";

const $ = (id) => document.getElementById(id);
const api = (method, args) => window.beatspider.invoke(method, args);
const model = {
  page: "discover",
  step: 1,
  source: "online",
  drafts: {},
  results: [],
  library: [],
  playlist: [],
  selected: new Set(),
  librarySelected: new Set(),
  tablePages: { results: 0, library: 0 },
  snapshot: null,
  busy: false,
  scanning: false,
  searchState: "idle",
  toastTimer: null,
  audio: null,
};
const sourceCopy = {
  online: [
    "你想听什么？",
    "输入歌名、歌手或关键词，例如：周杰伦",
    "也可以留空，浏览 BeatSaver 上的高评分歌曲。",
  ],
  playlist: [
    "选择你的歌曲列表",
    "选择 .bplist 文件，或粘贴 BeatSaver 歌单链接",
    "支持 .bplist / JSON 歌单文件，以及 BeatSaver 歌单页面链接。",
  ],
  mapper: [
    "你想找哪位谱师？",
    "例如 Joetastic、谱师 ID 或个人页面链接",
    "输入 BeatSaver 谱师名称、数字用户 ID 或个人页面链接。",
  ],
  manual: [
    "粘贴歌曲 ID 或链接",
    "例如 50d3e, 158d6，或 https://beatsaver.com/maps/50d3e",
    "多个 ID / Hash / 链接用空格或逗号隔开，也支持 !bsr 命令。",
  ],
  cache: [
    "选择缓存来源（可选）",
    "留空使用已缓存的数据，或选择 JSON / 粘贴 https:// 缓存链接",
    "本地缓存可离线筛选。在线缓存应为 BeatSaver 元数据 JSON，不是歌曲 ZIP。",
  ],
  scoresaber: [
    "按 ScoreSaber 排位曲找歌",
    "无需输入文字；下一步可填写最低和最高星级",
    "直接读取排位榜单，再获取对应的 BeatSaver 歌曲。星级单位是星，不是块/秒。",
  ],
  beastsaber: [
    "粘贴 BeastSaber 页面或歌单链接",
    "https://bsaber.com/… 或 https://beatsaver.com/playlists/…",
    "读取页面中的歌曲链接或歌单。旧页面若已改变，请从网站下载 .bplist 再导入。",
  ],
};
// Shared navigation and feedback. Native file operations go through preload.
function toast(message, error = false) {
  clearTimeout(model.toastTimer);
  $("toast").textContent = message;
  $("toast").className = "toast" + (error ? " error" : "");
  model.toastTimer = setTimeout(() => $("toast").classList.add("hidden"), 6500);
}
function status(message) {
  $("statusMessage").textContent = message;
}
function handle(fn) {
  return async (event) => {
    try {
      await fn(event);
    } catch (e) {
      toast(e.message, true);
      status(e.message);
    }
  };
}
function on(id, event, fn) {
  $(id).addEventListener(event, handle(fn));
}
function goPage(page) {
  model.page = page;
  document
    .querySelectorAll(".page")
    .forEach((el) => el.classList.toggle("hidden", el.id !== "page-" + page));
  document
    .querySelectorAll(".nav-item[data-page]")
    .forEach((el) => el.classList.toggle("active", el.dataset.page === page));
  $("pageTitle").textContent = {
    discover: "发现歌曲",
    library: "本地曲库",
    downloads: "下载任务",
    playlist: "我的歌单",
    settings: "设置与工具",
    help: "使用指南",
  }[page];
  if (page === "playlist") renderPlaylist();
  if (page === "settings") syncSettings();
  if (page === "downloads") renderQueue();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function step(number) {
  if (model.busy) return;
  if (number === 2) checkSource();
  model.step = number;
  $("page-discover").dataset.currentStep = String(number);
  for (let i = 1; i <= 3; i++)
    $("step-" + i).classList.toggle("hidden", i !== number);
  document.querySelectorAll(".step").forEach((el) => {
    const n = Number(el.dataset.step);
    el.classList.toggle("active", n === number);
    el.classList.toggle("done", n < number);
    if (n === number) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
  });
  if (number === 3) renderResults();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function selectSource(source, { preserve = false } = {}) {
  if (!sourceCopy[source])
    throw new Error("这份配置使用了不支持的歌曲来源，请重新选择来源");
  if (!preserve) model.drafts[model.source] = $("sourceInput").value;
  model.source = source;
  document.querySelectorAll("[data-source]").forEach((el) => {
    const selected = el.dataset.source === source;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-pressed", String(selected));
  });
  const [label, placeholder, hint] = sourceCopy[source];
  $("sourceLabel").textContent = label;
  $("sourceInput").placeholder = placeholder;
  $("sourceHint").textContent = hint;
  $("sourceInput").value = model.drafts[source] || "";
  $("sourceInput").disabled = source === "scoresaber";
  $("browseSource").classList.toggle(
    "hidden",
    !["playlist", "cache"].includes(source),
  );
  $("quickChips").classList.toggle("hidden", source !== "online");
  if (["cache", "scoresaber", "beastsaber"].includes(source))
    document.querySelector(".more-sources").open = true;
}
function checkSource() {
  const input = $("sourceInput").value.trim();
  if (
    ["playlist", "mapper", "manual", "beastsaber"].includes(model.source) &&
    !input
  ) {
    step(1);
    $("sourceInput").focus();
    throw new Error(
      "请先" +
        {
          playlist: "选择一个歌单文件或粘贴歌单链接",
          mapper: "填写谱师名字或 ID",
          manual: "填写歌曲 ID 或链接",
          beastsaber: "粘贴页面或歌单链接",
        }[model.source],
    );
  }
  model.drafts[model.source] = input;
  return input;
}
function collectConfig() {
  const input = checkSource();
  const limits = {};
  for (const [id, label, max] of [
    ["maxResults", "最多显示歌曲数", 10000],
    ["maxPages", "最多检索页数", 500],
    ["startPage", "起始页", 1000000],
  ]) {
    const value = Number($(id).value);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      step(2);
      $(id).focus();
      throw new Error(`${label}请填写 1–${max} 之间的整数`);
    }
    limits[id] = value;
  }
  return {
    version: 4,
    source: model.source,
    input,
    filters: readFilters(),
    sort: $("sortOrder").value,
    maxResults: limits.maxResults,
    maxPages: limits.maxPages,
    page: limits.startPage - 1,
    naming: model.snapshot.settings.naming,
  };
}
function filterIssues(filters) {
  const errors = validateFilters(filters);
  if (filters.text.trim() && !filters.textFields.length)
    errors.push("使用文字筛选时，请至少勾选一个搜索字段");
  if (filters.cover.enabled) {
    if (!filters.cover.include.trim() && !filters.cover.exclude.trim())
      errors.push("请填写至少一个封面标签，或关闭封面识别");
    for (const key of ["minConfidence", "excludeConfidence"]) {
      const value = filters.cover[key];
      if (
        value === "" ||
        !Number.isFinite(Number(value)) ||
        Number(value) < 0 ||
        Number(value) > 100
      ) {
        errors.push("封面标签置信度请填写 0–100 之间的数字");
        break;
      }
    }
  }
  return errors;
}

// Rendering reads the model; it never starts downloads or changes files.
function filteredLibrary() {
  const q = $("librarySearch").value.trim().toLowerCase();
  return model.library.filter(
    (s) =>
      !q ||
      [s.name, s.mapper, s.subtitle, s.id].some((v) =>
        String(v || "")
          .toLowerCase()
          .includes(q),
      ),
  );
}
function lookup(id) {
  return [...model.results, ...model.library, ...model.playlist].find(
    (s) => s.id === id,
  );
}
function renderResults() {
  $("resultsTable").innerHTML = model.results.length
    ? songsHTML(
        model.results,
        model.selected,
        "results",
        model.tablePages.results,
      )
    : emptyHTML(
        ...{
          idle: [
            "准备好发现新音乐了吗？",
            "完成前两步后，点击“查找符合条件的歌曲”。",
          ],
          running: [
            "正在查找歌曲",
            "请稍候；需要提前结束时，可点击“停止搜索”。",
          ],
          done: [
            "没有找到符合条件的歌曲",
            "点击“调整条件”，降低筛选要求或增加检索页数后重试。",
          ],
          cancelled: [
            "搜索已停止",
            "目前没有符合条件的结果。可以调整条件后重新查找。",
          ],
          error: [
            "这次查找没有完成",
            "查看上方提示，调整条件或检查网络后重新查找。",
          ],
        }[model.searchState],
        "search",
      );
  $("resultSelection").textContent = `已选 ${model.selected.size} 首`;
  $("downloadSelectedCount").textContent = model.selected.size;
  $("downloadSelected").disabled = !model.selected.size || model.busy;
  $("exportResults").disabled = !model.selected.size || model.busy;
  $("addResultsToPlaylist").disabled = !model.selected.size || model.busy;
  $("selectAllResults").checked =
    !!model.results.length &&
    model.results.every((s) => model.selected.has(s.id));
  $("selectAllResults").indeterminate =
    model.selected.size > 0 && !$("selectAllResults").checked;
  $("selectAllResults").disabled = !model.results.length || model.busy;
}
function renderLibrary() {
  const songs = filteredLibrary();
  $("libraryTable").innerHTML = songs.length
    ? songsHTML(
        songs,
        model.librarySelected,
        "library",
        model.tablePages.library,
      )
    : model.library.length
      ? emptyHTML(
          "没有找到匹配的本地歌曲",
          "试试其他歌名、歌手、谱师或歌曲 ID，或清空搜索文字。",
          "search",
        )
      : songsHTML([], model.librarySelected, "library");
  $("libraryCount").innerHTML = `${model.library.length}<small>首</small>`;
  $("librarySelection").textContent = `已选 ${model.librarySelected.size} 首`;
  $("libraryBadge").textContent = model.library.length;
  $("selectAllLibrary").checked =
    !!songs.length && songs.every((s) => model.librarySelected.has(s.id));
  $("selectAllLibrary").indeterminate =
    songs.some((s) => model.librarySelected.has(s.id)) &&
    !$("selectAllLibrary").checked;
  $("exportLibrary").disabled = !model.librarySelected.size;
  $("addLibraryPlaylist").disabled = !model.librarySelected.size;
  $("unpackLibrary").disabled = !model.library.some(
    (s) => model.librarySelected.has(s.id) && s.localType === "zip",
  );
}
function renderQueue() {
  if (!model.snapshot) return;
  const { queue, active, paused } = model.snapshot;
  const counts = {
    done: queue.filter((j) => ["done", "skipped"].includes(j.status)).length,
    error: queue.filter((j) => j.status === "error").length,
    pending: queue.filter((j) => j.status === "pending").length,
  };
  $("downloadOverview").innerHTML = [
    ["进行中", active],
    ["已完成 / 已有", counts.done],
    ["等待中", counts.pending],
    ["待重试", counts.error],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat-card"><span>${label}</span><strong>${value}</strong></div>`,
    )
    .join("");
  $("queueTable").innerHTML = queueHTML(queue);
  document.querySelectorAll("[data-progress]").forEach((el) => {
    const job = queue.find((j) => j.id === el.dataset.progress);
    el.style.width = (job?.progress || 0) + "%";
  });
  $("queueState").textContent = paused
    ? active
      ? "已暂停队列 · 正在下载的文件会先完成"
      : counts.pending
        ? "已暂停 · 点击“继续下载”开始"
        : "队列未启动"
    : active
      ? "正在下载"
      : counts.error
        ? "存在失败项，可重试"
        : queue.length
          ? "当前任务已结束"
          : "等待添加歌曲";
  $("pauseQueue").disabled = paused || (!active && !counts.pending);
  $("resumeQueue").disabled = !counts.pending;
  $("retryQueue").disabled = !counts.error;
  $("clearQueue").disabled = !counts.done;
  $("queueBadge").textContent = active + counts.pending;
  $("queueBadge").classList.toggle("hidden", active + counts.pending === 0);
  $("footerQueue").textContent = active
    ? `${active} 首正在下载 · ${counts.pending} 首等待中`
    : counts.pending
      ? `${counts.pending} 首等待继续下载`
      : "没有进行中的下载";
  renderLogs();
}
function renderLogs() {
  if (!model.snapshot) return;
  $("logList").innerHTML =
    model.snapshot.logs
      .slice(-100)
      .reverse()
      .map(
        (l) =>
          `<div class="log-entry ${l.level === "error" ? "error" : ""}">${h(new Date(l.time).toLocaleTimeString("zh-CN"))}　${h(l.message)}</div>`,
      )
      .join("") || '<p class="muted">暂无日志</p>';
}
function saveWorkingPlaylist() {
  try {
    localStorage.setItem(
      "working-playlist",
      JSON.stringify({
        songs: model.playlist,
        title: $("playlistTitle").value,
        author: $("playlistAuthor").value,
        description: $("playlistDescription").value,
      }),
    );
  } catch {
    toast("歌单草稿超出本地存储容量，请及时导出 .bplist", true);
  }
}
function renderPlaylist() {
  $("playlistTable").innerHTML = playlistHTML(model.playlist);
  $("playlistCount").textContent = model.playlist.length + " 首歌曲";
  $("savePlaylist").disabled = !model.playlist.length;
}
function addToPlaylist(ids) {
  return addSongsToPlaylist(ids.map(lookup).filter(Boolean));
}
function addSongsToPlaylist(songs) {
  let added = 0;
  for (const song of songs) {
    if (
      !model.playlist.some(
        (s) =>
          s.id === song.id ||
          (song.hash &&
            s.hash &&
            s.hash.toLowerCase() === song.hash.toLowerCase()),
      )
    ) {
      model.playlist.push(song);
      added++;
    }
  }
  if (!added) {
    toast(songs.length ? "这些歌曲已在歌单中" : "请先勾选歌曲");
    return 0;
  }
  renderPlaylist();
  saveWorkingPlaylist();
  toast(`已加入 ${added} 首歌曲，可在“我的歌单”调整顺序和导出`);
  return added;
}
function updateDownloadHint() {
  const path = model.snapshot?.extractionPath;
  $("extractionHint").textContent = $("extractAfterDownload").checked
    ? path
      ? `解压后保存在：${path}。每首歌一个文件夹，原 ZIP 也会保留。`
      : "每首歌解压为独立文件夹，原 ZIP 也会保留；完成后可在下载任务中查看保存位置。"
    : "保留 ZIP 歌曲包。PC 玩家可勾选解压；Quest 玩家按所用工具的教程导入。";
}
function syncSettings() {
  if (!model.snapshot) return;
  const s = model.snapshot.settings;
  for (const [id, key] of [
    ["settingOutput", "output"],
    ["settingLibrary", "library"],
    ["settingSkip", "skip"],
    ["concurrency", "concurrency"],
    ["namingTemplate", "naming"],
  ])
    $(id).value = s[key] || "";
  $("settingExtract").value = String(s.extract);
  $("extractAfterDownload").checked = s.extract;
  $("outputPath").textContent = s.output;
  $("outputPath").title = s.output;
  $("libraryPath").textContent = s.library;
  $("libraryPath").title = s.library;
  $("cacheCount").textContent = model.snapshot.cacheCount;
  updateDownloadHint();
}
async function saveSettings(part) {
  const settings = await api("settings", {
    ...model.snapshot.settings,
    ...part,
  });
  model.snapshot.settings = settings;
  syncSettings();
  return settings;
}
async function scanLibrary(folder) {
  if (model.scanning) throw new Error("正在扫描曲库，请等待扫描结束");
  model.scanning = true;
  $("refreshLibrary").disabled = true;
  $("chooseLibrary").disabled = true;
  status("正在扫描本地曲库…");
  try {
    const result = await api("scan", { folder });
    model.library = result.songs;
    model.librarySelected = new Set();
    model.tablePages.library = 0;
    renderLibrary();
    $("libraryPath").textContent = folder;
    $("libraryPath").title = folder;
    $("libraryErrors").textContent = result.errors.length
      ? `${result.errors.length} 个文件未能读取：` +
        result.errors
          .slice(0, 5)
          .map((e) => e.path + "（" + e.error + "）")
          .join("；")
      : "";
    status(
      `本地曲库已就绪 · ${result.songs.length} 首歌曲${result.errors.length ? " · 部分文件未能读取" : ""}`,
    );
    return result;
  } finally {
    model.scanning = false;
    $("refreshLibrary").disabled = false;
    $("chooseLibrary").disabled = false;
  }
}
function setBusy(busy) {
  model.busy = busy;
  document
    .querySelectorAll('#step-1 button,#step-2 button,.step,[data-step="2"]')
    .forEach((el) => (el.disabled = busy));
  $("importPlaylist").disabled = busy;
  renderResults();
}
async function runSearch() {
  if (model.busy) return;
  const config = collectConfig(),
    errors = filterIssues(config.filters);
  $("filterError").classList.add("hidden");
  if (errors.length) {
    $("filterError").textContent = errors.join("；");
    $("filterError").classList.remove("hidden");
    step(2);
    return;
  }
  if (config.filters.cover.enabled)
    await api("visionToken", { token: $("visionToken").value.trim() });
  model.results = [];
  model.selected = new Set();
  model.tablePages.results = 0;
  model.searchState = "running";
  step(3);
  setBusy(true);
  $("resultsTitle").textContent = "正在查找符合条件的歌曲…";
  $("resultsHint").textContent = "查找结束后，可勾选歌曲并下载。";
  $("searchProgress").querySelector("span").textContent = "正在查找歌曲…";
  $("searchProgress").classList.remove("hidden");
  $("searchNotice").classList.add("hidden");
  $("searchAgain").classList.add("hidden");
  $("cancelSearch").disabled = false;
  $("cancelSearch").classList.remove("hidden");
  status("正在查找歌曲…");
  try {
    const result = await api("search", config);
    model.results = result.songs;
    model.searchState = result.cancelled ? "cancelled" : "done";
    $("resultsTitle").textContent = result.cancelled
      ? `搜索已停止 · 已找到 ${result.songs.length} 首`
      : result.songs.length
        ? `找到 ${result.songs.length} 首符合条件的歌曲`
        : "没有找到符合条件的歌曲";
    $("resultsHint").textContent =
      `已读取 ${result.scanned} 首 · ${result.cancelled ? "仅展示停止前已找到的结果" : result.truncated ? "已达到数量或页数上限，可调整条件继续查找" : "本次搜索完成"}${result.songs.length ? " · 勾选后再下载" : ""}`;
    if (result.warnings.length || !result.songs.length) {
      $("searchNotice").textContent = result.warnings.length
        ? `部分歌曲未能读取：${result.warnings.slice(0, 3).join("；")}`
        : "试试降低筛选要求、清空关键词，或增加检索页数。缺少已启用指标的歌曲会被过滤。";
      $("searchNotice").classList.remove("hidden");
    }
    status(
      `${result.cancelled ? "搜索已停止 · " : ""}找到 ${result.songs.length} 首歌曲${result.songs.length ? " · 选择喜欢的歌曲再下载" : " · 可调整条件重新查找"}`,
    );
  } catch (e) {
    model.searchState = "error";
    $("searchNotice").textContent = e.message;
    $("searchNotice").classList.remove("hidden");
    $("resultsTitle").textContent = "这次查找没有完成";
    $("resultsHint").textContent = "按提示调整后，可以重新查找。";
    throw e;
  } finally {
    setBusy(false);
    $("searchProgress").classList.add("hidden");
    $("searchAgain").classList.remove("hidden");
    $("searchAgain").innerHTML = icon("refresh") + "重新查找";
    $("cancelSearch").classList.add("hidden");
  }
}
async function exportSongs(ids, details = {}) {
  if (!ids.length) throw new Error("请先勾选歌曲");
  const songs = ids.map((id) => lookup(id) || id);
  const file = await api("pick", { save: true, title: "保存 Beat Saber 歌单" });
  if (!file) return;
  const r = await api("exportPlaylist", { ids: songs, file, details });
  toast(`已导出 ${r.count} 首歌曲的歌单`);
}
async function loadConfig(file) {
  if (model.busy) throw new Error("请先等待当前查找结束，再导入配置");
  const { config, warnings } = await api("configLoad", { file });
  if (!sourceCopy[config.source])
    throw new Error("这份配置使用了不支持的歌曲来源，请重新选择配置");
  model.drafts[config.source] = String(config.input || "");
  selectSource(config.source, { preserve: true });
  showFilters(config.filters);
  $("maxResults").value = config.maxResults || 40;
  $("maxPages").value = config.maxPages || 10;
  $("startPage").value = Number(config.page || 0) + 1;
  $("sortOrder").value = config.sort || "Rating";
  if (!$("sortOrder").value) $("sortOrder").value = "Rating";
  clearPresetSelection();
  $("importNotice").textContent =
    `已载入筛选配置，请检查来源、条件与保存位置。\n配置中的旧路径和文件命名规则不会覆盖“设置与工具”中的选项。${warnings.length ? "\n" + warnings.join("\n") : ""}`;
  $("importNotice").classList.remove("hidden");
  goPage("discover");
  step(1);
  toast("配置已载入，请检查来源和保存位置");
}
function clearPresetSelection() {
  document.querySelectorAll("[data-preset]").forEach((el) => {
    el.classList.remove("selected");
    el.setAttribute("aria-pressed", "false");
  });
}

document.addEventListener(
  "click",
  handle(async (event) => {
    const el = event.target.closest("button");
    if (!el || el.disabled) return;
    if (el.dataset.page) goPage(el.dataset.page);
    if (el.dataset.step) step(Number(el.dataset.step));
    if (el.dataset.source) selectSource(el.dataset.source);
    if (el.dataset.query != null) $("sourceInput").value = el.dataset.query;
    if (el.dataset.preset) {
      showFilters(presetFilters(el.dataset.preset));
      document.querySelectorAll("[data-preset]").forEach((b) => {
        b.classList.toggle("selected", b === el);
        b.setAttribute("aria-pressed", String(b === el));
      });
    }
    if (el.dataset.tablePage) {
      const key = el.dataset.tablePage;
      model.tablePages[key] = Math.max(
        0,
        model.tablePages[key] + Number(el.dataset.direction),
      );
      key === "results" ? renderResults() : renderLibrary();
    }
    if (el.dataset.detail) {
      const song = lookup(el.dataset.detail);
      if (song) {
        $("songDetails").innerHTML = detailsHTML(song);
        $("detailDialog").showModal();
      }
    }
    if (el.dataset.preview) {
      const song = lookup(el.dataset.preview);
      if (!validMedia(song?.preview)) return;
      if (model.audio) {
        model.audio.pause();
        if (model.audio.datasetId === song.id) {
          model.audio = null;
          toast("已停止试听");
          return;
        }
      }
      model.audio = new Audio(song.preview);
      model.audio.datasetId = song.id;
      model.audio.addEventListener("error", () =>
        toast("试听音频暂时无法播放，请稍后重试", true),
      );
      await model.audio.play();
      toast("正在试听：" + song.name + "（再次点击可停止）");
    }
    if (el.dataset.external)
      await api("external", { url: el.dataset.external });
    if (el.dataset.legacy) {
      await api("legacy", { tool: el.dataset.legacy });
      toast("已打开原版兼容工具，新版设置不会应用到该窗口");
    }
    if (el.dataset.pickSetting) {
      const p = await api("pick", { kind: "folder" });
      if (p)
        $(
          {
            output: "settingOutput",
            library: "settingLibrary",
            skip: "settingSkip",
          }[el.dataset.pickSetting],
        ).value = p;
    }
    if (el.dataset.reorder != null) {
      const index = Number(el.dataset.reorder),
        next = index + Number(el.dataset.direction);
      if (next >= 0 && next < model.playlist.length) {
        [model.playlist[index], model.playlist[next]] = [
          model.playlist[next],
          model.playlist[index],
        ];
        renderPlaylist();
        saveWorkingPlaylist();
        const movedButton =
          document.querySelector(
            `[data-reorder="${next}"][data-direction="${el.dataset.direction}"]:not(:disabled)`,
          ) ||
          document.querySelector(`[data-reorder="${next}"]:not(:disabled)`);
        movedButton?.focus();
      }
    }
    if (el.dataset.remove != null) {
      model.playlist.splice(Number(el.dataset.remove), 1);
      renderPlaylist();
      saveWorkingPlaylist();
    }
  }),
);
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.select) {
    const set =
      el.dataset.select === "results" ? model.selected : model.librarySelected;
    if (el.checked) set.add(el.dataset.id);
    else set.delete(el.dataset.id);
    el.dataset.select === "results" ? renderResults() : renderLibrary();
    document
      .querySelector(
        `[data-select="${el.dataset.select}"][data-id="${CSS.escape(el.dataset.id)}"]`,
      )
      ?.focus();
  }
  if (el.closest("#step-2") && !el.matches("[data-preset]"))
    clearPresetSelection();
});
document.addEventListener(
  "error",
  (event) => {
    if (event.target instanceof HTMLImageElement) {
      const span = document.createElement("span");
      span.className = "song-cover";
      span.innerHTML = icon("music");
      event.target.replaceWith(span);
    }
  },
  true,
);

on("toFilters", "click", () => {
  checkSource();
  if (model.source === "scoresaber") {
    $("rankedFilter").value = "yes";
    clearPresetSelection();
  }
  step(2);
});
on("browseSource", "click", async () => {
  const file = await api("pick", {
    kind: model.source === "cache" ? "cache" : "playlist",
  });
  if (file) $("sourceInput").value = file;
});
on("sourceInput", "keydown", (event) => {
  if (event.key === "Enter") $("toFilters").click();
});
on("resetFilters", "click", () => {
  showFilters(defaultFilters());
  document.querySelectorAll("[data-preset]").forEach((el) => {
    el.classList.toggle("selected", el.dataset.preset === "all");
    el.setAttribute("aria-pressed", String(el.dataset.preset === "all"));
  });
  toast("已恢复为不限条件");
});
on("acgCover", "click", () => {
  $("coverInclude").value = "Anime";
  $("coverExclude").value = "Animated Cartoon";
  $("coverEnabled").checked = true;
  clearPresetSelection();
});
on("findSongs", "click", runSearch);
on("searchAgain", "click", runSearch);
on("cancelSearch", "click", async () => {
  $("cancelSearch").disabled = true;
  try {
    await api("cancelSearch");
    if (model.busy) status("正在停止搜索，已读取的结果会保留…");
  } catch (e) {
    $("cancelSearch").disabled = false;
    throw e;
  }
});
on("importConfig", "click", async () => {
  const file = await api("pick", { kind: "config" });
  if (file) await loadConfig(file);
});
on("saveConfig", "click", async () => {
  const config = collectConfig(),
    errors = filterIssues(config.filters);
  if (errors.length) throw new Error(errors.join("；"));
  const file = await api("pick", { kind: "config", save: true });
  if (file) {
    await api("configSave", { config, file });
    toast("筛选方案已保存");
  }
});
on("selectAllResults", "change", () => {
  model.selected = $("selectAllResults").checked
    ? new Set(model.results.map((s) => s.id))
    : new Set();
  renderResults();
});
on("selectAllLibrary", "change", () => {
  const checked = $("selectAllLibrary").checked;
  for (const song of filteredLibrary()) {
    if (checked) model.librarySelected.add(song.id);
    else model.librarySelected.delete(song.id);
  }
  renderLibrary();
});
on("chooseOutput", "click", async () => {
  const folder = await api("pick", {
    kind: "folder",
    defaultPath: model.snapshot.settings.output,
    title: "选择歌曲保存位置",
  });
  if (folder) await saveSettings({ output: folder });
});
on("extractAfterDownload", "change", updateDownloadHint);
on("downloadSelected", "click", async () => {
  if (!model.selected.size) throw new Error("请先选择歌曲");
  $("downloadSelected").disabled = true;
  try {
    const r = await api("enqueue", {
      ids: [...model.selected],
      options: {
        output: model.snapshot.settings.output,
        extract: $("extractAfterDownload").checked,
      },
    });
    toast(
      `已加入 ${r.count} 首歌曲${r.skipped ? "，跳过已有 " + r.skipped + " 首" : ""}`,
    );
    goPage("downloads");
  } finally {
    renderResults();
  }
});
on("exportResults", "click", () => exportSongs([...model.selected]));
on("exportLibrary", "click", () => exportSongs([...model.librarySelected]));
on("addResultsToPlaylist", "click", () => addToPlaylist([...model.selected]));
on("addLibraryPlaylist", "click", () =>
  addToPlaylist([...model.librarySelected]),
);
on("chooseLibrary", "click", async () => {
  const folder = await api("pick", {
    kind: "folder",
    title: "选择存放歌曲 ZIP 或歌曲文件夹的目录",
  });
  if (folder) {
    await saveSettings({ library: folder });
    await scanLibrary(folder);
  }
});
on("refreshLibrary", "click", () =>
  scanLibrary(model.snapshot.settings.library),
);
on("librarySearch", "input", () => {
  model.tablePages.library = 0;
  renderLibrary();
});
on("unpackLibrary", "click", async () => {
  if (!model.librarySelected.size) throw new Error("请先勾选本地 ZIP 歌曲");
  const output = await api("pick", {
    kind: "folder",
    title: "选择解压后歌曲的保存位置",
  });
  if (output) {
    status("正在解压歌曲…");
    const r = await api("unpack", { ids: [...model.librarySelected], output });
    toast(`已解压 ${r.count} 首歌曲`);
    status("歌曲解压完成");
  }
});
on("openDownloads", "click", async () => {
  const error = await api("openFolder");
  if (error) throw new Error(error);
});
on("pauseQueue", "click", () => api("queue", { action: "pause" }));
on("resumeQueue", "click", () => api("queue", { action: "resume" }));
on("retryQueue", "click", () => api("queue", { action: "retry" }));
on("clearQueue", "click", () => api("queue", { action: "clear" }));
on("savePlaylist", "click", () =>
  exportSongs(
    model.playlist.map((s) => s.id),
    {
      title: $("playlistTitle").value,
      author: $("playlistAuthor").value,
      description: $("playlistDescription").value,
    },
  ),
);
for (const id of ["playlistTitle", "playlistAuthor", "playlistDescription"])
  on(id, "input", saveWorkingPlaylist);
on("importPlaylist", "click", async () => {
  if (model.busy) throw new Error("请先等待当前查找结束");
  const file = await api("pick", { kind: "playlist" });
  if (!file) return;
  status("正在读取歌单中的歌曲…");
  setBusy(true);
  try {
    const r = await api("search", {
      source: "playlist",
      input: file,
      filters: defaultFilters(),
      maxResults: 10000,
      maxPages: 500,
    });
    const added = addSongsToPlaylist(r.songs);
    goPage("playlist");
    const problems = [
      r.cancelled
        ? "读取已停止"
        : r.truncated
          ? "已达到读取数量或页数上限"
          : "",
      ...r.warnings.slice(0, 2),
    ].filter(Boolean);
    $("playlistNotice").textContent = problems.length
      ? `已读取 ${r.songs.length} 首，加入 ${added} 首。部分内容未完成：${problems.join("；")}`
      : "";
    $("playlistNotice").classList.toggle("hidden", !problems.length);
    if (!r.songs.length)
      throw new Error("这份歌单没有可读取的歌曲，请检查文件或网络后重试");
    status(
      `歌单已合并 · 加入 ${added} 首${problems.length ? " · 部分内容未能读取" : ""}`,
    );
  } finally {
    setBusy(false);
  }
});
on("clearSkip", "click", () => {
  $("settingSkip").value = "";
});
on("saveSettings", "click", async () => {
  const previous = model.snapshot.settings.library;
  await saveSettings({
    output: $("settingOutput").value,
    library: $("settingLibrary").value,
    skip: $("settingSkip").value,
    concurrency: Number($("concurrency").value),
    naming: $("namingTemplate").value || "[bsr] ([歌名] - [谱师])",
    extract: $("settingExtract").value === "true",
  });
  toast("设置已保存");
  if (previous !== model.snapshot.settings.library)
    await scanLibrary(model.snapshot.settings.library);
});
on("exportCache", "click", async () => {
  const file = await api("pick", { kind: "cache", save: true });
  if (file) {
    await api("cacheExport", { file });
    toast("歌曲数据缓存已导出");
  }
});
on("importCache", "click", async () => {
  const file = await api("pick", { kind: "cache" });
  if (file) {
    model.drafts.cache = file;
    selectSource("cache", { preserve: true });
    showFilters(defaultFilters());
    goPage("discover");
    step(2);
    toast("缓存来源已选择，点击“查找符合条件的歌曲”读取");
  }
});
on("enrichLibrary", "click", async () => {
  if (!model.library.length) throw new Error("请先在本地曲库扫描歌曲");
  $("enrichLibrary").disabled = true;
  status("正在更新曲库在线信息…");
  try {
    const r = await api("enrich", { ids: model.library.map((s) => s.id) });
    await scanLibrary(model.snapshot.settings.library);
    toast(
      `已更新 ${r.count} 首歌曲${r.errors.length ? "；部分歌曲暂时无法获取信息" : ""}`,
    );
  } finally {
    $("enrichLibrary").disabled = false;
  }
});
on("packFolder", "click", async () => {
  const folder = await api("pick", {
    kind: "folder",
    title: "选择要打包的歌曲目录",
  });
  if (!folder) return;
  const file = await api("pick", { kind: "zip", save: true });
  if (file) {
    status("正在打包歌曲目录…");
    await api("pack", { folder, file });
    toast("歌曲目录已打包");
    status("打包完成");
  }
});
on("loadLegacyPreset", "click", async () => {
  const file = $("legacyPreset").value;
  if (!file) throw new Error("请先选择一个配置");
  await loadConfig(file);
});
on("closeDetails", "click", () => $("detailDialog").close());

// Engine events update live status even when another page is open.
window.beatspider.onEvent((event) => {
  if (event.type === "state") {
    model.snapshot = event.data;
    renderQueue();
    $("cacheCount").textContent = event.data.cacheCount;
    updateDownloadHint();
  } else if (event.type === "queue") {
    Object.assign(model.snapshot, event.data);
    renderQueue();
  } else if (event.type === "log") {
    if (model.snapshot) {
      model.snapshot.logs.push(event.data);
      model.snapshot.logs = model.snapshot.logs.slice(-200);
    }
    renderLogs();
    status(event.data.message);
  } else if (event.type === "progress") {
    status(event.data.message);
    $("searchProgress").querySelector("span").textContent = event.data.message;
  }
});
async function initialize() {
  mountIcons();
  initializeFilterForm();
  showFilters(presetFilters("beginner"));
  selectSource("online", { preserve: true });
  model.snapshot = await api("init");
  syncSettings();
  renderQueue();
  renderResults();
  renderLibrary();
  try {
    const saved = JSON.parse(
      localStorage.getItem("working-playlist") || "null",
    );
    if (saved) {
      model.playlist = Array.isArray(saved.songs)
        ? saved.songs.filter(
            (song) =>
              song &&
              typeof song.id === "string" &&
              typeof song.name === "string",
          )
        : [];
      $("playlistTitle").value = saved.title || "我的第一份歌单";
      $("playlistAuthor").value = saved.author || "";
      $("playlistDescription").value = saved.description || "";
    }
  } catch {}
  renderPlaylist();
  const presets = await api("presets");
  $("legacyPreset").innerHTML =
    '<option value="">选择一个示例配置…</option>' +
    presets
      .map((p) => `<option value="${h(p.file)}">${h(p.name)}</option>`)
      .join("");
  try {
    await scanLibrary(model.snapshot.settings.library);
  } catch (e) {
    status("请在“本地曲库”选择歌曲目录");
    $("libraryErrors").textContent = e.message;
  }
}
initialize().catch((e) => {
  toast("界面初始化失败：" + e.message, true);
  status(e.message);
});
