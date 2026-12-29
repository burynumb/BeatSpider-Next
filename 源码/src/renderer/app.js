import { mountIcons, icon } from "./modules/icons.js";
import { initializePlaylistPicker } from "./modules/playlist-picker.js";
import { chooseLibraryCopies } from "./modules/library-copies.js";
import { openGamePreview } from "./modules/game-preview.js";
import { newPlaylistSongs } from "../core/playlist-songs.mjs";
import {
  playlistInput,
  playlistSources,
  replacePlaylistSource,
} from "../core/playlist-input.mjs";
import {
  escapeHTML as h,
  songsHTML,
  foldersHTML,
  filterLibrarySongs,
  hasDuplicate,
  queueHTML,
  filterPlaylists,
  playlistListHTML,
  playlistFoldersHTML,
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
  directories: [],
  playlist: [],
  playlistSelected: new Set(),
  playlistFile: "",
  playlistModified: null,
  playlistDirty: false,
  catalog: [],
  catalogRequest: 0,
  selected: new Set(),
  librarySelected: new Set(),
  tablePages: { results: 0, library: 0 },
  snapshot: null,
  busy: false,
  checkingDownloads: false,
  scanning: false,
  searchState: "idle",
  toastTimer: null,
  audio: null,
};
const sourceCopy = {
  online: [
    "你想听什么？",
    "输入歌名、歌手或关键词",
    "留空可浏览 BeatSaver 高评分歌曲。",
  ],
  playlist: [
    "选择歌单（可多选）",
    "粘贴歌单链接",
    "按住 Ctrl 或 Shift 可多选 .bplist 和 JSON 文件，也可粘贴 BeatSaver 歌单链接。",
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
    "无需输入文字，可在筛选条件中设置星级",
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
  if (page === "playlist") {
    renderPlaylist();
    if (!$("refreshPlaylists").disabled) void refreshPlaylists();
  }
  if (page === "settings") syncSettings();
  if (page === "downloads") renderQueue();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function step(number) {
  if (model.busy) return;
  model.step = number;
  $("page-discover").dataset.currentStep = String(number);
  $("step-1").classList.toggle("hidden", number !== 1);
  $("step-2").classList.toggle("hidden", number !== 2);
  document.querySelectorAll(".step").forEach((el) => {
    const n = Number(el.dataset.step);
    el.classList.toggle("active", n === number);
    el.classList.toggle("done", n < number);
    if (n === number) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
  });
  if (number === 2) renderResults();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function sourceValue() {
  const draft = model.drafts[model.source];
  return Array.isArray(draft) ? draft : $("sourceInput").value;
}
function renderSourceInput(input) {
  const files =
    model.source === "playlist" &&
    (Array.isArray(input) || /^(?:[a-z]:[\\/]|\\\\)/i.test(input))
      ? playlistSources(input)
      : [];
  const picked = files.length > 0;
  const text = Array.isArray(input) ? "" : String(input || "");
  model.drafts[model.source] = picked ? files : text;
  $("sourceInput").value = picked ? "" : text;
  for (const id of ["sourceLabel", "sourceIcon", "sourceInput"])
    $(id).classList.toggle("hidden", picked);
  $("browseSource").textContent = picked ? "继续添加" : "选择文件";
  $("playlistSourceSummary").classList.toggle("hidden", !picked);
  $("playlistSourceCount").textContent = picked
    ? `已选 ${files.length} 个歌单`
    : "";
  $("playlistSources").classList.toggle("hidden", !picked);
  $("playlistSources").innerHTML = files
    .map((file, i) => {
      const name = h(file.split(/[\\/]/).at(-1));
      return `<li title="${h(file)}">${icon("list")}<span>${name}</span>
        <button class="icon-button" data-remove-source="${i}" aria-label="移除 ${name}" title="从本次选择中移除">×</button></li>`;
    })
    .join("");
  $("sourceHint").textContent = picked
    ? "按顺序查找并去重，共用结果上限。"
    : sourceCopy[model.source][2];
}
function selectSource(source, { preserve = false } = {}) {
  if (!sourceCopy[source])
    throw new Error("这份配置使用了不支持的歌曲来源，请重新选择来源");
  if (!preserve) model.drafts[model.source] = sourceValue();
  model.source = source;
  document.querySelectorAll("[data-source]").forEach((el) => {
    const selected = el.dataset.source === source;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-pressed", String(selected));
  });
  const [label, placeholder] = sourceCopy[source];
  $("sourceLabel").textContent = label;
  $("sourceInput").placeholder = placeholder;
  renderSourceInput(model.drafts[source]);
  $("sourceInput").disabled = source === "scoresaber";
  $("browseSource").classList.toggle(
    "hidden",
    !["playlist", "cache"].includes(source),
  );
  $("quickChips").classList.toggle("hidden", source !== "online");
  if (source === "scoresaber" && !preserve && $("rankedFilter").value !== "yes") {
    $("rankedFilter").value = "yes";
    clearPresetSelection();
  }
  if (["cache", "scoresaber", "beastsaber"].includes(source))
    document.querySelector(".more-sources").open = true;
}
function checkSource() {
  const value = sourceValue();
  if (Array.isArray(value)) return playlistInput(value);
  const input = value.trim();
  if (
    ["playlist", "mapper", "manual", "beastsaber"].includes(model.source) &&
    !input
  ) {
    if (model.step !== 1) step(1);
    $("sourceInput").focus();
    throw new Error(
      "请先" +
        {
          playlist: "选择歌单文件或粘贴歌单链接",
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
      if (model.step !== 1) step(1);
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
  return filterLibrarySongs(model.library, {
    search: $("librarySearch").value,
    source: $("librarySource").value,
    extraction: $("libraryExtraction").value,
    duplicatesOnly: $("libraryDuplicatesOnly").checked,
  });
}
function lookup(id) {
  if (model.page === "playlist") return model.playlist.find((s) => s.id === id);
  if (model.page === "library") return model.library.find((s) => s.id === id);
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
            "点击“调整条件”选择来源和筛选条件，或直接点击“开始查找”。",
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
  $("downloadSelected").disabled =
    !model.selected.size || model.busy || model.checkingDownloads;
  updateSkipHint();
  $("exportResults").disabled = !model.selected.size || model.busy;
  $("addResultsToPlaylist").disabled = !model.selected.size || model.busy;
  $("selectAllResults").checked =
    !!model.results.length &&
    model.results.every((s) => model.selected.has(s.id));
  $("selectAllResults").indeterminate =
    model.selected.size > 0 && !$("selectAllResults").checked;
  $("selectAllResults").disabled = !model.results.length || model.busy;
}
function selectedFolders() {
  return [...document.querySelectorAll("[data-folder-index]:checked")].map(
    (el) => model.directories[Number(el.dataset.folderIndex)].folder,
  );
}
function updateFolderSelection() {
  const count = selectedFolders().length;
  const total = model.directories.length;
  $("selectAllFolders").checked = total > 0 && count === total;
  $("selectAllFolders").indeterminate = count > 0 && count < total;
  $("selectAllFolders").disabled = model.scanning || !total;
  $("removeFolders").disabled = model.scanning || !count;
  $("removeFolders").textContent = count ? `移除所选（${count}）` : "移除所选";
}
function renderFolders() {
  const folders = model.directories.map((d) => d.folder);
  const selected = $("librarySource").value;
  $("folderCount").textContent = `曲库目录（${folders.length}）`;
  $("libraryFolders").innerHTML = foldersHTML(
    model.directories,
    model.scanning,
  );
  $("librarySource").replaceChildren(
    new Option("全部来源目录", ""),
    ...folders.map((folder) => new Option(folder, folder)),
  );
  if (folders.includes(selected)) $("librarySource").value = selected;
  $("librarySource").disabled = !folders.length;
  $("settingLibrary").value = `已添加 ${folders.length} 个目录`;
  $("settingLibrary").title = folders.join("\n");
  $("refreshLibrary").disabled = model.scanning || !folders.length;
  $("chooseLibrary").disabled = model.scanning;
  updateLibraryDeleteButton();
  updateFolderSelection();
}
function updateLibraryDeleteButton() {
  $("deleteLibrarySongs").disabled =
    model.scanning || !model.librarySelected.size;
}
function renderLibrary() {
  const songs = filteredLibrary();
  $("libraryTable").innerHTML = songs.length
    ? songsHTML(
        songs,
        model.librarySelected,
        "library",
        model.tablePages.library,
        $("libraryDuplicatesOnly").checked,
      )
    : model.library.length
      ? emptyHTML(
          "没有找到匹配的本地歌曲",
          "试试选择“全部解压状态”和“全部来源目录”、取消“仅看重复”或清空搜索框。",
          "search",
        )
      : songsHTML([], model.librarySelected, "library");
  $("libraryCount").textContent =
    songs.length === model.library.length
      ? `${songs.length} 首`
      : `${songs.length} / ${model.library.length} 首`;
  $("librarySelection").textContent = `已选 ${model.librarySelected.size} 首`;
  $("libraryBadge").textContent = model.library.length;
  $("selectAllLibrary").checked =
    !!songs.length && songs.every((s) => model.librarySelected.has(s.id));
  $("selectAllLibrary").indeterminate =
    songs.some((s) => model.librarySelected.has(s.id)) &&
    !$("selectAllLibrary").checked;
  $("exportLibrary").disabled = !model.librarySelected.size;
  $("addLibraryPlaylist").disabled = !model.librarySelected.size;
  updateLibraryDeleteButton();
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
  $("openExtracted").classList.toggle("hidden", !lastExtraction());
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
function lastExtraction() {
  return model.snapshot.queue.findLast(
    (job) =>
      job.extract && job.result && ["done", "skipped"].includes(job.status),
  );
}
function renderPlaylistList() {
  const query = $("playlistSearch").value.trim().toLowerCase();
  const matches = filterPlaylists(model.catalog, query);
  $("playlistTotal").textContent = query
    ? `${matches.length} / ${model.catalog.length}`
    : model.catalog.length;
  $("playlistList").innerHTML = matches.length
    ? playlistListHTML(matches, model.playlistFile)
    : query
      ? "<p>没有匹配的歌单，试试其他关键词。</p>"
      : "<p>还没有已保存的歌单。可以添加歌单文件夹，或将右侧的草稿保存为 .bplist。</p>";
}
async function refreshPlaylists() {
  const request = ++model.catalogRequest;
  $("refreshPlaylists").disabled = true;
  $("playlistList").setAttribute("aria-busy", "true");
  $("playlistWarnings").textContent = "";
  $("playlistWarnings").title = "";
  try {
    const result = await api("listPlaylists");
    if (request !== model.catalogRequest) return;
    const { playlists, folders, defaultFolder, warnings } = result;
    model.catalog = playlists;
    // Drafts saved by previous releases did not record a file timestamp.
    if (model.playlistFile && model.playlistModified == null) {
      const current = playlists.find((p) => p.file === model.playlistFile);
      if (current) {
        model.playlistModified = current.modified;
        saveWorkingPlaylist(model.playlistDirty);
      }
    }
    $("playlistFolderCount").textContent = `歌单目录（${folders.length + 1}）`;
    $("playlistFolders").innerHTML = playlistFoldersHTML(
      defaultFolder,
      folders,
    );
    if (warnings.length) {
      $("playlistWarnings").textContent =
        `${warnings.length} 项未能读取 · ${warnings[0]}`;
      $("playlistWarnings").title = warnings.join("\n");
    }
    renderPlaylistList();
  } catch (error) {
    if (request === model.catalogRequest)
      $("playlistWarnings").textContent = "歌单列表刷新失败：" + error.message;
  } finally {
    if (request === model.catalogRequest) {
      $("refreshPlaylists").disabled = false;
      $("playlistList").removeAttribute("aria-busy");
    }
  }
}
function renderPlaylistState() {
  const filename = model.playlistFile.split(/[\\/]/).at(-1);
  $("playlistState").textContent = model.playlistDirty
    ? `未保存${filename ? " · " + filename : "的草稿"}`
    : filename || "当前草稿";
  $("playlistState").title = model.playlistFile;
  for (const id of ["renamePlaylist", "deletePlaylist", "savePlaylistAs"]) {
    $(id).classList.toggle("hidden", !filename);
    $(id).disabled = model.busy;
  }
  $("savePlaylist").textContent = filename ? "保存" : "保存为 .bplist";
  $("savePlaylist").disabled =
    model.busy || (filename ? !model.playlistDirty : !model.playlist.length);
  $("savePlaylistAs").disabled = model.busy || !model.playlist.length;
}
function saveWorkingPlaylist(dirty = true) {
  model.playlistDirty = dirty;
  renderPlaylistState();
  const save = (songs) =>
    localStorage.setItem(
      "working-playlist",
      JSON.stringify({
        songs,
        file: model.playlistFile,
        modified: model.playlistModified,
        dirty,
        title: $("playlistTitle").value,
        author: $("playlistAuthor").value,
        description: $("playlistDescription").value,
      }),
    );
  try {
    save(model.playlist);
  } catch {
    // Embedded local cover images can exceed the draft storage quota.
    try {
      save(
        model.playlist.map((song) =>
          song.cover?.startsWith("data:") ? { ...song, cover: "" } : song,
        ),
      );
    } catch {
      toast("歌单草稿超出本地存储容量，请及时导出 .bplist", true);
    }
  }
}
function selectedPlaylistSongs() {
  return model.playlist.filter((song) => model.playlistSelected.has(song.id));
}
function updatePlaylistSelection() {
  const total = model.playlist.length;
  const count = model.playlistSelected.size;
  const all = $("selectAllPlaylist");
  all.disabled = !total || model.busy;
  all.checked = total > 0 && count === total;
  all.indeterminate = count > 0 && count < total;
  $("playlistCount").textContent = total + " 首歌曲";
  $("playlistCount").classList.toggle("hidden", count > 0);
  $("findMoreSongs").classList.toggle("hidden", count > 0);
  $("playlistSelection").textContent = `已选 ${count} / ${total} 首`;
  $("playlistSelection").classList.toggle("hidden", !count);
  for (const id of ["removePlaylistSelected", "movePlaylistSelected"]) {
    $(id).classList.toggle("hidden", !count);
    $(id).disabled = !count || model.busy;
  }
  $("downloadPlaylist").disabled =
    !total || model.busy || model.checkingDownloads;
  $("playlistDownloadLabel").textContent = count ? "下载已选" : "下载歌单";
}
function renderPlaylist() {
  renderPlaylistState();
  $("playlistTable").innerHTML = playlistHTML(
    model.playlist,
    model.playlistSelected,
  );
  updatePlaylistSelection();
}
function appendSongs(songs) {
  const additions = newPlaylistSongs(model.playlist, songs);
  model.playlist.push(...additions);
  return additions.length;
}
function loadPlaylist(playlist, file) {
  model.playlist = [];
  model.playlistSelected.clear();
  model.playlistFile = file;
  model.playlistModified = playlist.modified;
  $("playlistTitle").value = playlist.title;
  $("playlistAuthor").value = playlist.author;
  $("playlistDescription").value = playlist.description;
  $("playlistNotice").classList.add("hidden");
  return appendSongs(playlist.songs);
}
const choosePlaylist = initializePlaylistPicker({
  on,
  api,
  add: addSongsToPlaylist,
  move: movePlaylistSongs,
});
function addToPlaylist(selected, source) {
  if ($("playlistEditor").inert) throw new Error("请等待当前歌单操作完成");
  const byId = new Map(source.map((song) => [song.id, song]));
  const songs = [...selected].map((id) => byId.get(id)).filter(Boolean);
  if (!songs.length) throw new Error("请先勾选歌曲");
  const draft = {
    file: "",
    title: "当前草稿",
    author: $("playlistTitle").value || "未命名歌单",
    count: model.playlist.length,
  };
  return choosePlaylist(songs, {
    draft,
    currentFile: model.playlistFile,
    dirty: model.playlistDirty,
  });
}
async function addSongsToPlaylist(songs, target) {
  let added;
  if (target.file === "") {
    added = appendSongs(songs);
    if (added) saveWorkingPlaylist();
  } else {
    const result = await api("addToPlaylist", {
      ids: songs.map(({ id, hash, name, mapper }) => ({
        id,
        hash,
        name,
        mapper,
      })),
      file: target.file,
      modified: target.modified,
      title: target.title,
    });
    added = result.added;
    // Keep unrelated work intact, including drafts that have not been exported.
    if (!model.playlistDirty) {
      try {
        loadPlaylist(
          await api("importPlaylist", { file: result.file }),
          result.file,
        );
        saveWorkingPlaylist(false);
      } catch (error) {
        toast("歌单已保存，重新打开失败：" + error.message, true);
        return;
      }
    } else if (model.playlistFile === result.file && added) {
      if (model.playlistModified === target.modified)
        model.playlistModified = result.modified;
      appendSongs(songs);
      saveWorkingPlaylist();
    }
    $("playlistSearch").value = "";
  }
  renderPlaylist();
  const skipped = songs.length - added;
  toast(
    added
      ? `已向《${target.title}》加入 ${added} 首歌曲${skipped ? "，跳过 " + skipped + " 首重复歌曲" : ""}`
      : `所选歌曲已在《${target.title}》中`,
  );
}
function downloadOptions(mode) {
  return { extract: mode !== "zip", keepZip: mode !== "folder" };
}
function updateSkipHint() {
  const hint = $("skipExistingHint");
  if (model.checkingDownloads) {
    hint.textContent = "正在核对本地文件，请稍候…";
    return;
  }
  if (!$("skipExisting").checked) {
    hint.textContent = "优先复制或解压曲库中的歌曲，保留原文件。";
    return;
  }
  const local = playlistDownloadSongs.length
    ? playlistDownloadSongs.filter((s) => s.local).length
    : model.results.filter((s) => s.local && model.selected.has(s.id)).length;
  hint.textContent =
    (local ? `所选歌曲中，曲库已有 ${local} 首。` : "") +
    "入队前检查曲库、保存位置和解压目录。";
}
function updateDownloadHint() {
  const mode = $("downloadMode").value;
  const path =
    mode === "folder"
      ? model.snapshot.settings.output
      : model.snapshot.zipExtractionPath;
  $("extractionHint").textContent =
    mode === "zip"
      ? "每首歌保存为一个 ZIP 压缩包。"
      : mode === "folder"
        ? `每首歌的文件夹直接放在 ${path}。不新增 ZIP，已有 ZIP 会保留。`
        : `保留 ZIP，每首歌的文件夹放在 ${path}。`;
}
function syncSettings(resetMode = false) {
  if (!model.snapshot) return;
  const s = model.snapshot.settings;
  for (const [id, key] of [
    ["settingOutput", "output"],
    ["settingSkip", "skip"],
    ["concurrency", "concurrency"],
    ["namingTemplate", "naming"],
  ])
    $(id).value = s[key] || "";
  $("settingExtract").value =
    s.keepZip === false ? "folder" : s.extract ? "both" : "zip";
  $("settingSkipExisting").checked = s.skipExisting !== false;
  if (resetMode) {
    $("downloadMode").value = $("settingExtract").value;
    $("skipExisting").checked = $("settingSkipExisting").checked;
    updateSkipHint();
  }
  $("outputPath").textContent = s.output;
  $("outputPath").title = s.output;
  $("cacheCount").textContent = model.snapshot.cacheCount;
  updateDownloadHint();
}
async function saveSettings(part) {
  const settings = await api("settings", part);
  model.snapshot.settings = settings;
  syncSettings("extract" in part || "keepZip" in part || "skipExisting" in part);
  return settings;
}
function refreshLocalSources() {
  const byId = new Map(model.library.map((s) => [s.id, s]));
  const byHash = new Map(
    model.library.filter((s) => s.hash).map((s) => [s.hash.toLowerCase(), s]),
  );
  for (const song of [...model.results, ...model.playlist]) {
    const current =
      byId.get(song.id) || (song.hash && byHash.get(song.hash.toLowerCase()));
    song.local = !!current;
    song.localPath = current?.localPath;
    song.localType = current?.localType;
    song.localSources = current?.localSources;
  }
  if (model.results.length) renderResults();
  else updateSkipHint();
  if (model.page === "playlist") renderPlaylist();
}
function applyLibraryScan(result, resetFilters = false) {
  model.directories = result.directories;
  model.library = result.songs;
  model.librarySelected = new Set();
  model.tablePages.library = 0;
  if (resetFilters) {
    $("librarySource").value = "";
    $("libraryExtraction").value = "";
    $("librarySearch").value = "";
  }
  const repeated = result.songs.filter(hasDuplicate).length;
  $("libraryDuplicatesOnly").disabled = !repeated;
  if (!repeated) $("libraryDuplicatesOnly").checked = false;
  $("libraryDuplicates").textContent = repeated
    ? `全库 ${repeated} 首重复 · 额外 ${result.duplicates} 份`
    : "未发现重复歌曲";
  $("libraryDuplicates").className = repeated ? "tag amber" : "muted";
  refreshLocalSources();
  renderLibrary();
  $("libraryErrors").textContent = result.errors.length
    ? `${result.errors.length} 个文件或目录未能读取：` +
      result.errors
        .slice(0, 5)
        .map((e) => e.path + "（" + e.error + "）")
        .join("；")
    : "";
  status(
    `本地曲库已就绪 · ${result.directories.length} 个目录 · ${result.songs.length} 首歌曲${repeated ? " · " + repeated + " 首重复" : ""}${result.errors.length ? " · 部分内容未能读取" : ""}`,
  );
}
async function scanLibrary(folders) {
  if (model.scanning) throw new Error("正在扫描曲库，请等待扫描结束");
  model.scanning = true;
  renderFolders();
  status("正在扫描本地曲库…");
  try {
    const result = await api("scan", { folders });
    applyLibraryScan(result, !!folders);
    return result;
  } finally {
    model.scanning = false;
    renderFolders();
  }
}
function setBusy(busy, editingPlaylist = false) {
  model.busy = busy;
  document
    .querySelectorAll("#step-1 button, [data-step]")
    .forEach((el) => (el.disabled = busy));
  $("importPlaylist").disabled = busy;
  $("mergePlaylist").disabled = busy;
  $("newPlaylist").disabled = busy;
  $("playlistList").inert = busy;
  $("playlistEditor").inert = busy && editingPlaylist;
  renderPlaylistState();
  updatePlaylistSelection();
  renderResults();
}
async function runSearch() {
  if (model.busy) return;
  $("filterError").classList.add("hidden");
  const config = collectConfig(),
    errors = filterIssues(config.filters);
  if (errors.length) {
    if (model.step !== 1) step(1);
    $("filterError").textContent = errors.join("；");
    $("filterError").classList.remove("hidden");
    $("filterError").scrollIntoView({ block: "nearest" });
    return;
  }
  if (config.filters.cover.enabled)
    await api("visionToken", { token: $("visionToken").value.trim() });
  model.results = [];
  model.selected = new Set();
  model.tablePages.results = 0;
  model.searchState = "running";
  step(2);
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
        ? `部分内容未能读取：${result.warnings.slice(0, 3).join("；")}`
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
async function exportSongs(ids, details = {}, asCopy = false) {
  if (!ids.length) throw new Error("请先勾选歌曲");
  const songs = ids.map((id) =>
    typeof id === "string" ? lookup(id) || id : id,
  );
  const file = await api("pick", {
    save: true,
    title: "保存 Beat Saber 歌单",
    playlistTitle: asCopy
      ? (details.title || "我的歌单") + " - 副本"
      : details.title?.trim(),
  });
  if (!file) return;
  const r = await api("exportPlaylist", { ids: songs, file, details });
  toast(`已导出 ${r.count} 首歌曲的歌单`);
  return r;
}
async function loadConfig(file) {
  if (model.busy) throw new Error("请先等待当前查找结束，再导入配置");
  const { config, warnings } = await api("configLoad", { file });
  if (!sourceCopy[config.source])
    throw new Error("这份配置使用了不支持的歌曲来源，请重新选择配置");
  model.drafts[config.source] = config.input;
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
        $("songDetails").innerHTML = detailsHTML(
          song,
          model.library.some((entry) => entry.id === song.id),
        );
        $("detailDialog").showModal();
        $("detailDialog").scrollTop = 0;
        if (el.closest(".song-sources"))
          $("songDetails")
            .querySelector(".source-details")
            ?.scrollIntoView({ block: "nearest" });
      }
    }
    if (el.dataset.revealSong) {
      const error = el.parentElement.querySelector(".source-error");
      error.textContent = "";
      try {
        await api("revealSong", { path: el.dataset.revealSong });
      } catch (e) {
        error.textContent = e.message;
      }
    }
    if (el.dataset.gamePreview) {
      const song = model.library.find((s) => s.id === el.dataset.gamePreview);
      if (!song) throw new Error("请重新扫描本地曲库后再预览");
      model.audio?.pause();
      model.audio = null;
      openGamePreview(song, model.page === "library" ? $("librarySource").value : "");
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
    if (el.dataset.removeFolder != null) {
      await removeFolders([
        model.directories[Number(el.dataset.removeFolder)].folder,
      ]);
    }
    if (el.dataset.remove != null) {
      const [removed] = model.playlist.splice(Number(el.dataset.remove), 1);
      model.playlistSelected.delete(removed.id);
      renderPlaylist();
      saveWorkingPlaylist();
    }
  }),
);
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.dataset.folderIndex != null) updateFolderSelection();
  if (el.dataset.select === "playlist") {
    if (el.checked) model.playlistSelected.add(el.dataset.id);
    else model.playlistSelected.delete(el.dataset.id);
    updatePlaylistSelection();
    return;
  }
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
  if (el.closest(".filter-options, #advancedFilters")) clearPresetSelection();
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

on("browseSource", "click", async () => {
  if (model.source === "cache") {
    const file = await api("pick", { kind: "cache" });
    if (file) $("sourceInput").value = file;
    return;
  }
  const files = await api("pick", {
    kind: "playlist",
    multiple: true,
    title: "选择歌单文件（可按住 Ctrl 或 Shift 多选）",
  });
  if (!files?.length) return;
  const current = model.drafts.playlist;
  renderSourceInput(Array.isArray(current) ? [...current, ...files] : files);
});
on("clearPlaylistSources", "click", () => {
  renderSourceInput("");
  $("sourceInput").focus();
});
on("playlistSources", "click", (event) => {
  const index = event.target.closest("[data-remove-source]")?.dataset
    .removeSource;
  if (index == null) return;
  renderSourceInput(model.drafts.playlist.filter((_, i) => i !== Number(index)));
  const buttons = $("playlistSources").querySelectorAll("button");
  (buttons[index] || buttons[buttons.length - 1] || $("browseSource")).focus();
});
on("sourceInput", "keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) $("findSongs").click();
});
on("advancedFilters", "toggle", (event) => {
  const panel = event.currentTarget;
  panel.querySelector("summary b").textContent = panel.open ? "收起" : "展开";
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
on("downloadMode", "change", updateDownloadHint);
on("skipExisting", "change", updateSkipHint);
async function enqueueSongs(ids) {
  if (model.checkingDownloads) return;
  model.checkingDownloads = true;
  $("downloadOptions").inert = true;
  $("downloadSelected").disabled = true;
  $("downloadPlaylist").disabled = true;
  updateSkipHint();
  try {
    const { count, skipped } = await api("enqueue", {
      ids,
      options: {
        output: model.snapshot.settings.output,
        skipExisting: $("skipExisting").checked,
        ...downloadOptions($("downloadMode").value),
      },
    });
    $("skipExisting").checked = model.snapshot.settings.skipExisting !== false;
    if (skipped && skipped === ids.length)
      toast(`已排除本地已有的 ${skipped} 首，无需下载`);
    else if (!count && !skipped) toast("所选歌曲已在下载队列中");
    else
      toast(
        `已加入 ${count} 首歌曲${skipped ? "，已排除本地已有的 " + skipped + " 首" : ""}`,
      );
    if (count) goPage("downloads");
  } finally {
    model.checkingDownloads = false;
    $("downloadOptions").inert = false;
    updatePlaylistSelection();
    renderResults();
  }
}
on("downloadSelected", "click", async () => {
  if (!model.selected.size) throw new Error("请先选择歌曲");
  await enqueueSongs([...model.selected]);
});
on("exportResults", "click", () => exportSongs([...model.selected]));
on("exportLibrary", "click", () => exportSongs([...model.librarySelected]));
on("addResultsToPlaylist", "click", () =>
  addToPlaylist(model.selected, model.results),
);
on("addLibraryPlaylist", "click", () =>
  addToPlaylist(model.librarySelected, model.library),
);
on("chooseLibrary", "click", async () => {
  const folders = await api("pick", {
    kind: "folder",
    multiple: true,
    title: "添加曲库文件夹（可按住 Ctrl 多选）",
  });
  if (!folders?.length) return;
  const current = model.directories.map((d) => d.folder);
  const result = await scanLibrary([...current, ...folders]);
  const count = result.directories.length - current.length;
  toast(
    count
      ? `已添加 ${count} 个目录，曲库共 ${result.songs.length} 首歌曲`
      : "所选目录已在曲库中",
  );
});
async function removeFolders(folders) {
  if (!folders.length) return;
  const remaining = model.directories
    .map((d) => d.folder)
    .filter((folder) => !folders.includes(folder));
  await scanLibrary(remaining);
  toast(`已移除 ${folders.length} 个目录，原文件已保留`);
}
on("selectAllFolders", "change", () => {
  for (const box of document.querySelectorAll("[data-folder-index]"))
    box.checked = $("selectAllFolders").checked;
  updateFolderSelection();
});
on("removeFolders", "click", () => removeFolders(selectedFolders()));
on("refreshLibrary", "click", () => scanLibrary());
function filterLibrary() {
  model.tablePages.library = 0;
  renderLibrary();
}
on("librarySearch", "input", filterLibrary);
on("librarySource", "change", filterLibrary);
on("libraryExtraction", "change", filterLibrary);
on("libraryDuplicatesOnly", "change", filterLibrary);
on("deleteLibrarySongs", "click", async () => {
  if (model.scanning || !model.librarySelected.size) return;
  const selections = await chooseLibraryCopies(
    model.library.filter((s) => model.librarySelected.has(s.id)),
    new Set(filteredLibrary()),
    $("librarySource").value,
  );
  if (!selections.length) return;
  model.scanning = true;
  $("page-library").inert = true;
  status("正在核对选中的本地歌曲…");
  try {
    const result = await api("deleteLibrarySongs", { selections });
    if (!result) {
      status("已取消删除本地歌曲");
      return;
    }
    if (result.library) applyLibraryScan(result.library);
    let message = `已将 ${result.deletedSongs} 份本地歌曲移到回收站`;
    if (result.failedSongs)
      message += `，${result.failedSongs} 份未能回收，详情见日志`;
    if (!result.library) message += "。请重新扫描本地曲库";
    status(message);
    toast(message, result.failedSongs || !result.library);
  } finally {
    model.scanning = false;
    $("page-library").inert = false;
    renderFolders();
  }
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
    if (r.inLibrary) {
      toast(`已解压 ${r.count} 首歌曲`);
      await scanLibrary();
    } else {
      toast(
        `已解压 ${r.count} 首歌曲。将保存位置添加到本地曲库后，即可按“已解压”筛选。`,
      );
      status("歌曲解压完成");
    }
  }
});
on("openDownloads", "click", async () => {
  const error = await api("openFolder");
  if (error) throw new Error(error);
});
on("openExtracted", "click", async () => {
  const job = lastExtraction();
  if (!job) return;
  const error = await api("openFolder", { extractionJob: job.id });
  if (error) throw new Error(error);
});
on("pauseQueue", "click", () => api("queue", { action: "pause" }));
on("resumeQueue", "click", () => api("queue", { action: "resume" }));
on("retryQueue", "click", () => api("queue", { action: "retry" }));
on("clearQueue", "click", () => api("queue", { action: "clear" }));
on("refreshPlaylists", "click", refreshPlaylists);
on("playlistSearch", "input", renderPlaylistList);
on("addPlaylistFolder", "click", async () => {
  const folders = await api("pick", {
    kind: "folder",
    multiple: true,
    title: "添加歌单文件夹（可按住 Ctrl 多选）",
  });
  if (!folders?.length) return;
  await saveSettings({
    playlistFolders: [...model.snapshot.settings.playlistFolders, ...folders],
  });
  $("playlistSearch").value = "";
  await refreshPlaylists();
});
on("playlistFolders", "click", async (event) => {
  const folder = event.target.closest("[data-remove-playlist-folder]")?.dataset
    .removePlaylistFolder;
  if (!folder) return;
  await saveSettings({
    playlistFolders: model.snapshot.settings.playlistFolders.filter(
      (path) => path !== folder,
    ),
  });
  await refreshPlaylists();
  toast("已移除歌单目录，原文件已保留");
});
function playlistTarget() {
  return { file: model.playlistFile, modified: model.playlistModified };
}
async function savePlaylist(asCopy = false) {
  if (model.busy) throw new Error("请等待当前操作完成");
  setBusy(true, true);
  try {
    const details = {
      title: $("playlistTitle").value.trim(),
      author: $("playlistAuthor").value,
      description: $("playlistDescription").value,
    };
    const direct = model.playlistFile && !asCopy;
    const result = direct
      ? await api("savePlaylist", {
          ...playlistTarget(),
          details,
          songs: model.playlist.map(({ id, hash, name, mapper }) => ({
            id,
            hash,
            name,
            mapper,
          })),
        })
      : await exportSongs(model.playlist, details, asCopy);
    if (!result) return;
    model.playlistFile = result.file;
    model.playlistModified = result.modified;
    if (direct) toast(`已保存《${result.title}》`);
    saveWorkingPlaylist(false);
    $("playlistSearch").value = "";
    await refreshPlaylists();
  } finally {
    setBusy(false);
  }
}
on("savePlaylist", "click", () => savePlaylist());
on("savePlaylistAs", "click", () => savePlaylist(true));
document.addEventListener("keydown", (event) => {
  if (
    model.page === "playlist" &&
    event.ctrlKey &&
    event.key.toLowerCase() === "s" &&
    !document.querySelector("dialog[open]")
  ) {
    event.preventDefault();
    $("savePlaylist").click();
  }
});
function updatePlaylistSource(previous, next) {
  const active = model.source === "playlist";
  const current = active ? sourceValue() : model.drafts.playlist;
  const updated = replacePlaylistSource(current, previous, next);
  if (current === updated) return;
  if (active) renderSourceInput(updated);
  else model.drafts.playlist = updated;
}
on("renamePlaylist", "click", () => {
  $("renamePlaylistError").classList.add("hidden");
  $("renamePlaylistName").value = $("playlistTitle").value;
  $("renamePlaylistDialog").showModal();
  $("renamePlaylistName").select();
});
on("cancelRenamePlaylist", "click", () => $("renamePlaylistDialog").close());
on("renamePlaylistName", "keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing)
    $("confirmRenamePlaylist").click();
});
on("renamePlaylistDialog", "cancel", (event) => {
  if ($("confirmRenamePlaylist").disabled) event.preventDefault();
});
on("confirmRenamePlaylist", "click", async () => {
  const previous = model.playlistFile;
  $("confirmRenamePlaylist").disabled = true;
  $("cancelRenamePlaylist").disabled = true;
  setBusy(true, true);
  try {
    const result = await api("renamePlaylist", {
      ...playlistTarget(),
      title: $("renamePlaylistName").value,
    });
    updatePlaylistSource(previous, result.file);
    model.playlistFile = result.file;
    model.playlistModified = result.modified;
    $("playlistTitle").value = result.title;
    saveWorkingPlaylist(model.playlistDirty);
    $("renamePlaylistDialog").close();
    $("playlistSearch").value = "";
    await refreshPlaylists();
    toast(`已重命名为《${result.title}》`);
  } catch (error) {
    $("renamePlaylistError").textContent = error.message;
    $("renamePlaylistError").classList.remove("hidden");
  } finally {
    $("confirmRenamePlaylist").disabled = false;
    $("cancelRenamePlaylist").disabled = false;
    setBusy(false);
  }
});
on("deletePlaylist", "click", async () => {
  setBusy(true, true);
  try {
    const deleted = await api("deletePlaylist", {
      ...playlistTarget(),
      dirty: model.playlistDirty,
    });
    if (!deleted) return;
    updatePlaylistSource(model.playlistFile, "");
    if (model.playlistDirty) {
      model.playlistFile = "";
      model.playlistModified = null;
      saveWorkingPlaylist();
    } else {
      resetPlaylist();
    }
    await refreshPlaylists();
    toast(
      model.playlistDirty
        ? "歌单已移到回收站，未保存的修改已保留为草稿"
        : "歌单已移到回收站，歌曲文件已保留",
    );
  } finally {
    setBusy(false);
  }
});
for (const id of ["playlistTitle", "playlistAuthor", "playlistDescription"])
  on(id, "input", () => saveWorkingPlaylist());
function confirmReplaceDraft(action) {
  return (
    !model.playlistDirty ||
    window.confirm(
      `${action}将替换未保存的草稿（${model.playlist.length} 首）。\n若要保留修改，请先取消并保存歌单。已保存的文件不会改变。`,
    )
  );
}
function resetPlaylist() {
  model.playlist = [];
  model.playlistSelected.clear();
  model.playlistFile = "";
  model.playlistModified = null;
  $("playlistTitle").value = "我的新歌单";
  $("playlistAuthor").value = "";
  $("playlistDescription").value = "";
  $("playlistNotice").classList.add("hidden");
  saveWorkingPlaylist(false);
  renderPlaylist();
  renderPlaylistList();
}
on("newPlaylist", "click", () => {
  if (!confirmReplaceDraft("新建歌单")) return;
  resetPlaylist();
  $("playlistTitle").select();
});
async function importPlaylist(merge, entry) {
  if (model.busy) throw new Error("请先等待当前查找结束");
  const file =
    entry?.dataset.openPlaylist ||
    (await api("pick", {
      kind: "playlist",
      title: merge ? "合并已有歌单" : "导入歌单",
    }));
  if (!file) return;
  if (!merge && !confirmReplaceDraft(`打开《${file.split(/[\\/]/).at(-1)}》`))
    return;
  setBusy(true, true);
  try {
    const playlist = await api("importPlaylist", { file });
    const added = merge
      ? appendSongs(playlist.songs)
      : loadPlaylist(playlist, file);
    const duplicates = playlist.songs.length - added;
    const summary = [
      merge ? `已合并，新增 ${added} 首` : `已导入 ${added} 首歌曲`,
      duplicates && `已跳过 ${duplicates} 首重复歌曲`,
      playlist.invalid && `${playlist.invalid} 条缺少有效 ID 或 Hash，已跳过`,
    ].filter(Boolean);
    $("playlistNotice").textContent = summary.join(" · ");
    $("playlistNotice").classList.toggle("hidden", summary.length === 1);
    renderPlaylist();
    status(summary.join(" · "));
    saveWorkingPlaylist(merge && (model.playlistDirty || added > 0));
    if (entry?.isConnected) {
      const active = $("playlistList").querySelector('[aria-current="true"]');
      active?.setAttribute("aria-current", "false");
      entry.setAttribute("aria-current", "true");
      if ($("playlistEditor").getBoundingClientRect().top < 0)
        $("playlistEditor").scrollIntoView({ block: "start" });
    } else {
      toast(summary[0]);
      $("playlistSearch").value = "";
      await refreshPlaylists();
    }
  } finally {
    setBusy(false);
  }
}
on("playlistList", "click", (event) => {
  const entry = event.target.closest("[data-open-playlist]");
  if (entry) return importPlaylist(false, entry);
});
on("importPlaylist", "click", () => importPlaylist(false));
on("mergePlaylist", "click", () => importPlaylist(true));
on("selectAllPlaylist", "change", (event) => {
  const checked = event.target.checked;
  model.playlistSelected = new Set(
    checked ? model.playlist.map((song) => song.id) : [],
  );
  for (const box of $("playlistTable").querySelectorAll(
    '[data-select="playlist"]',
  ))
    box.checked = checked;
  updatePlaylistSelection();
});
function removePlaylistSongs(ids, dirty) {
  model.playlist = model.playlist.filter((song) => !ids.has(song.id));
  model.playlistSelected.clear();
  saveWorkingPlaylist(dirty);
  renderPlaylist();
}
on("removePlaylistSelected", "click", () => {
  const count = model.playlistSelected.size;
  if (
    !count ||
    !window.confirm(
      `从当前歌单移除勾选的 ${count} 首歌曲？\n歌曲文件和其他歌单不会改变。`,
    )
  )
    return;
  removePlaylistSongs(model.playlistSelected, true);
  toast(
    `已移除 ${count} 首歌曲` +
      (model.playlistFile ? "，点击“保存”更新原歌单" : ""),
  );
});
on("movePlaylistSelected", "click", () => {
  const songs = selectedPlaylistSongs();
  if (songs.length)
    return choosePlaylist(songs, {
      moving: true,
      currentFile: model.playlistFile,
    });
});
async function movePlaylistSongs(songs, target) {
  const result = await api("movePlaylistSongs", {
    source: playlistTarget(),
    target: {
      file: target.file,
      modified: target.modified,
      title: target.title,
    },
    songs: songs.map(({ id, hash, name, mapper }) => ({
      id,
      hash,
      name,
      mapper,
    })),
  });
  const skipped = songs.length - result.moved.length;
  if (!result.moved.length) {
    toast("目标歌单已包含所选歌曲，原歌单未改变");
    return;
  }
  model.playlistModified = result.sourceModified;
  removePlaylistSongs(new Set(result.moved), model.playlistDirty);
  $("playlistSearch").value = "";
  await refreshPlaylists();
  toast(
    `已移动 ${result.moved.length} 首到《${result.title}》` +
      (skipped ? `，${skipped} 首重复歌曲留在原歌单` : ""),
  );
}
let playlistDownloadSongs = [];
on("downloadPlaylist", "click", () => {
  const selected = model.playlistSelected.size > 0;
  const songs = selected ? selectedPlaylistSongs() : model.playlist;
  if (!songs.length) throw new Error("请先选择歌曲");
  playlistDownloadSongs = songs.slice();
  updateSkipHint();
  $("playlistDownloadTitle").textContent =
    (selected ? "下载已选歌曲 · " : "下载歌单 · ") + $("playlistTitle").value;
  $("confirmPlaylistDownload").textContent =
    `确认下载（${selected ? "已选" : "共"} ${songs.length} 首）`;
  $("playlistDownloadError").classList.add("hidden");
  $("playlistDownloadOptions").append($("downloadOptions"));
  $("playlistDownloadDialog").showModal();
});
on("cancelPlaylistDownload", "click", () =>
  $("playlistDownloadDialog").close(),
);
on("playlistDownloadDialog", "close", () => {
  if ($("playlistDownloadDialog").open) return;
  playlistDownloadSongs = [];
  $("resultsDownloadOptions").append($("downloadOptions"));
  updateSkipHint();
});
on("confirmPlaylistDownload", "click", async () => {
  $("confirmPlaylistDownload").disabled = true;
  try {
    await enqueueSongs(
      playlistDownloadSongs.map(({ id, hash, name, mapper, imported }) => ({
        id,
        hash,
        name,
        mapper,
        imported,
      })),
    );
    $("playlistDownloadDialog").close();
  } catch (error) {
    $("playlistDownloadError").textContent = error.message;
    $("playlistDownloadError").classList.remove("hidden");
  } finally {
    $("confirmPlaylistDownload").disabled = false;
  }
});
on("clearSkip", "click", () => {
  $("settingSkip").value = "";
});
on("saveSettings", "click", async () => {
  await saveSettings({
    output: $("settingOutput").value,
    skip: $("settingSkip").value,
    skipExisting: $("settingSkipExisting").checked,
    concurrency: Number($("concurrency").value),
    naming: $("namingTemplate").value || "[bsr] ([歌名] - [谱师])",
    ...downloadOptions($("settingExtract").value),
  });
  toast("设置已保存");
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
    clearPresetSelection();
    goPage("discover");
    step(1);
    toast("缓存来源已选择，点击“查找符合条件的歌曲”读取");
  }
});
on("enrichLibrary", "click", async () => {
  if (!model.library.length) throw new Error("请先在本地曲库扫描歌曲");
  $("enrichLibrary").disabled = true;
  status("正在更新曲库在线信息…");
  try {
    const r = await api("enrich", { ids: model.library.map((s) => s.id) });
    await scanLibrary();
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
  showFilters(presetFilters("all"));
  selectSource("online", { preserve: true });
  model.snapshot = await api("init");
  model.directories = model.snapshot.settings.libraryFolders.map((folder) => ({
    folder,
  }));
  renderFolders();
  $("settingExtract").innerHTML = $("downloadMode").innerHTML;
  syncSettings(true);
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
      model.playlistFile = typeof saved.file === "string" ? saved.file : "";
      model.playlistModified = saved.modified ?? null;
      // Older drafts have no file or edit state. Protect them on first switch.
      model.playlistDirty = saved.dirty !== false;
      $("playlistTitle").value = saved.title ?? "我的第一份歌单";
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
    await scanLibrary();
  } catch (e) {
    status("请在“本地曲库”选择歌曲目录");
    $("libraryErrors").textContent = e.message;
  }
}
initialize().catch((e) => {
  toast("界面初始化失败：" + e.message, true);
  status(e.message);
});
