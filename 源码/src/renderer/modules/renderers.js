import { icon } from "./icons.js";
export const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const h = escapeHTML;
export const duration = (value) =>
  Number.isFinite(Number(value)) && value != null
    ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`
    : "—";
export const bytes = (value) =>
  value
    ? value > 1048576
      ? (value / 1048576).toFixed(1) + " MiB"
      : Math.round(value / 1024) + " KiB"
    : "—";
export function validMedia(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(".beatsaver.com");
  } catch {
    return false;
  }
}
export function coverHTML(song) {
  const valid =
    validMedia(song.cover) ||
    /^data:image\/(?:jpeg|png);base64,[a-z0-9+/=]+$/i.test(song.cover || "");
  return valid
    ? `<img class="song-cover" src="${h(song.cover)}" loading="lazy" alt="">`
    : `<span class="song-cover">${icon("music")}</span>`;
}
export function emptyHTML(title, description, iconName = "music") {
  return `<div class="empty-state"><div class="empty-icon">${icon(iconName)}</div><h3>${h(title)}</h3><p>${h(description)}</p></div>`;
}
export function sourceFolders(song) {
  return [
    ...new Set((song.localSources || []).flatMap((source) => source.folders)),
  ];
}
// The scanner has already merged overlapping roots into one entry per path.
export const hasDuplicate = (song) => song.localSources?.length > 1;
function libraryExtraction(song) {
  // A merged song can have a ZIP as its primary file and a folder elsewhere.
  if (!song.localSources?.length) return song.localType;
  return song.localSources.some((s) => s.type === "directory")
    ? "directory"
    : "zip";
}
export function filterLibrarySongs(
  songs,
  { search = "", source = "", extraction = "", duplicatesOnly = false } = {},
) {
  const q = search.trim().toLowerCase();
  const matches = (value) =>
    String(value || "")
      .toLowerCase()
      .includes(q);
  return songs.filter((song) => {
    if (duplicatesOnly && !hasDuplicate(song)) return false;
    if (source && !song.localSources?.some((s) => s.folders.includes(source)))
      return false;
    if (extraction && libraryExtraction(song) !== extraction) return false;
    return (
      !q ||
      [song.name, song.mapper, song.subtitle, song.id].some(matches) ||
      song.localSources?.some((s) => matches(s.path))
    );
  });
}
export function foldersHTML(directories, scanning) {
  if (!directories.length)
    return '<p class="muted">点击“添加文件夹”，可一次选择多个歌曲目录。</p>';
  return directories
    .map(({ folder, count, error, errors }, i) => {
      const label = error
        ? "无法读取"
        : count == null
          ? "等待扫描"
          : `${count} 首${errors ? " · " + errors + " 项异常" : ""}`;
      return `<div class="library-folder">
      <label class="check-label"><input type="checkbox" data-folder-index="${i}" ${scanning ? "disabled" : ""}>
        ${icon("folder")}<span>${h(folder)}</span>
      </label>
      <span class="${error || errors ? "folder-warning" : "muted"}" title="${h(error || label)}">${h(label)}</span>
      <button class="text-button" data-remove-folder="${i}" aria-label="移除目录 ${h(folder)}" ${scanning ? "disabled" : ""}>移除</button>
    </div>`;
    })
    .join("");
}
function sourceCell(song) {
  const folders = sourceFolders(song);
  const names = folders.map(
    (p) => p.split(/[\\/]/).filter(Boolean).at(-1) || p,
  );
  const label =
    names.slice(0, 2).join("、") +
    (names.length > 2 ? ` 等 ${names.length} 个` : "");
  const badge = hasDuplicate(song)
    ? `<span class="tag amber">重复 · ${song.localSources.length} 份</span><br>`
    : "";
  const paths = song.localSources?.map((s) => s.path) || folders;
  return `<td class="song-sources"><button class="text-button" data-detail="${h(song.id)}" title="${h(paths.join("\n"))}">${badge}${h(label || "查看位置")}</button></td>`;
}
function sourceLocations(song, showFolders = false) {
  return song.localSources
    .map(
      (source) => `<div class="source-location">
        <span class="tag">${source.type === "zip" ? "ZIP" : "已解压"}</span>
        <div class="source-path">${showFolders ? `<strong>${h(source.folders.join("、"))}</strong>` : ""}${h(source.path)}</div>
        <button class="text-button" data-reveal-song="${h(source.path)}" aria-label="在资源管理器中定位 ${h(source.path)}">${icon("folder")}定位</button>
        <span class="source-error" role="alert"></span>
      </div>`,
    )
    .join("");
}
function sourceDetails(song) {
  if (!song.localSources?.length)
    return song.localPath ? `<p>本地位置：${h(song.localPath)}</p>` : "";
  const heading = hasDuplicate(song)
    ? `重复歌曲位置 · 共 ${song.localSources.length} 份`
    : "来源目录与文件位置";
  return `<section class="source-details"><h3>${heading}</h3>${sourceLocations(song, true)}</section>`;
}
function gamePreviewButton(song, className) {
  return `<button class="${className}" data-game-preview="${h(song.id)}" aria-label="游玩预览 ${h(song.name)}">${icon("play")}游玩预览</button>`;
}
function songAction(song, library) {
  if (library) return gamePreviewButton(song, "preview-action");
  return validMedia(song.preview)
    ? `<button class="text-button" data-preview="${h(song.id)}" aria-label="试听 ${h(song.name)}">试听</button>`
    : `<button class="text-button" data-detail="${h(song.id)}">详情</button>`;
}
export function songsHTML(
  songs,
  selected,
  scope,
  page = 0,
  showLocations = false,
) {
  if (!songs.length)
    return emptyHTML(
      scope === "library" ? "这里还没有歌曲" : "等待下一首好歌",
      scope === "library"
        ? "添加存放 ZIP 或已解压歌曲的文件夹，程序会自动扫描。"
        : "先选择歌曲来源和筛选条件，再点击“开始查找”。",
      scope === "library" ? "library" : "search",
    );
  const size = 30,
    current = Math.min(page, Math.max(0, Math.ceil(songs.length / size) - 1)),
    rows = songs.slice(current * size, (current + 1) * size);
  return `<table class="songs-table"><thead><tr><th></th><th>歌曲 / 谱师</th>${scope === "library" ? "<th>来源目录</th>" : ""}<th>时长</th><th>块/秒</th><th>评分</th><th></th></tr></thead><tbody>${rows
    .map((s) => {
      const nps = (s.diffs || [])
        .map((d) => d.nps)
        .filter((n) => n != null && Number.isFinite(Number(n)));
      const npsText = nps.length
        ? `${Math.min(...nps).toFixed(1)}–${Math.max(...nps).toFixed(1)}`
        : "—";
      const library = scope === "library";
      const label = library
        ? libraryExtraction(s) === "directory"
          ? " · 已解压"
          : " · ZIP"
        : s.local
          ? " · 本地"
          : "";
      const locations =
        library && showLocations && hasDuplicate(s)
          ? `<tr class="song-locations"><td colspan="7">${sourceLocations(s)}</td></tr>`
          : "";
      return `<tr>
        <td><input type="checkbox" data-select="${scope}" data-id="${h(s.id)}" aria-label="选择 ${h(s.name)}" ${selected.has(s.id) ? "checked" : ""}></td>
        <td><div class="song-cell">${coverHTML(s)}<div class="song-copy">
          <button class="song-title" title="${h(s.name)}" data-detail="${h(s.id)}">${h(s.name)}</button>
          <span class="song-subtitle">${h(s.mapper || "未知谱师")}${label}</span>
        </div></div></td>
        ${library ? sourceCell(s) : ""}
        <td>${duration(s.duration)}<span class="song-subtitle">${s.bpm != null ? h(s.bpm) + " BPM" : ""}</span></td>
        <td>${npsText}${s.ranked ? '<br><span class="tag amber">排位曲</span>' : ""}</td>
        <td>${s.score != null ? `<span class="score">${(s.score * 100).toFixed(1)}%</span>` : '<span class="muted">未知</span>'}</td>
        <td>${songAction(s, library)}</td>
      </tr>${locations}`;
    })
    .join(
      "",
    )}</tbody></table>${songs.length > size ? `<div class="table-actions"><span class="muted">${current * size + 1}–${Math.min((current + 1) * size, songs.length)} / ${songs.length} 首</span><div class="button-group push-right"><button class="button secondary small" data-table-page="${scope}" data-direction="-1" ${current === 0 ? "disabled" : ""}>上一页</button><span class="muted">${current + 1} / ${Math.ceil(songs.length / size)}</span><button class="button secondary small" data-table-page="${scope}" data-direction="1" ${(current + 1) * size >= songs.length ? "disabled" : ""}>下一页</button></div></div>` : ""}`;
}
export function queueHTML(queue) {
  if (!queue.length)
    return emptyHTML(
      "还没有下载任务",
      "在“发现歌曲”中勾选喜欢的歌曲，再点击“下载已选歌曲”。",
      "download",
    );
  const labels = {
    pending: "等待中",
    running: "正在下载",
    done: "已完成",
    skipped: "已有文件，已跳过",
    error: "下载失败",
  };
  return `<table class="songs-table"><thead><tr><th></th><th>歌曲</th><th>进度</th><th>状态</th></tr></thead><tbody>${queue
    .slice(-200)
    .reverse()
    .map(
      (j, i) =>
        `<tr><td><span class="muted">${queue.length - i}</span></td><td class="queue-song"><strong>${h(j.map.metadata?.songName || j.map.name)}</strong><span class="song-subtitle">${h(j.map.metadata?.levelAuthorName || "")} · ${h(j.method || "准备中")}</span></td><td><div class="queue-progress"><i data-progress="${h(j.id)}"></i></div><span class="muted">${j.progress || 0}%${j.bytes ? " · " + bytes(j.bytes) : ""}</span></td><td><span class="queue-status ${j.status === "error" ? "error" : ""}">${labels[j.status] || h(j.status)}</span>${j.error ? `<div class="queue-error">${h(j.error)}</div>` : ""}</td></tr>`,
    )
    .join(
      "",
    )}</tbody></table>${queue.length > 200 ? '<p class="field-hint">界面显示最近 200 项；全部任务记录保存在用户数据中。</p>' : ""}`;
}
export function filterPlaylists(playlists, search) {
  const query = search.trim().toLowerCase();
  if (!query) return playlists;
  return playlists.filter(({ title, author, file }) =>
    [title, author, file].some((value) => value.toLowerCase().includes(query)),
  );
}
export function playlistListHTML(playlists, currentFile) {
  return playlists
    .map(({ file, title, author, count }) => {
      const filename = file.split(/[\\/]/).at(-1);
      const subtitle = [author, filename].filter(Boolean).join(" · ");
      return `<button class="catalog-entry" data-open-playlist="${h(file)}"
        aria-current="${file === currentFile}" title="${h(title)}&#10;${h(file)}">
        ${icon("list")}
        <span><strong>${h(title)}</strong><small class="muted">${h(subtitle)}</small></span>
        <small class="muted">${h(count)} 首</small>
      </button>`;
    })
    .join("");
}
export function playlistFoldersHTML(defaultFolder, folders) {
  return [defaultFolder, ...folders]
    .map(
      (folder, i) => `<div class="playlist-folder">
        <span>${h(folder)}</span>
        ${
          i === 0
            ? '<span class="tag push-right">默认</span>'
            : `<button class="text-button push-right" data-remove-playlist-folder="${h(folder)}" aria-label="移除歌单目录 ${h(folder)}">移除</button>`
        }
      </div>`,
    )
    .join("");
}
export function playlistHTML(songs, selected = new Set()) {
  if (!songs.length)
    return emptyHTML(
      "把喜欢的歌曲加进来",
      "从左侧选择歌单，或从搜索结果和本地曲库加入歌曲。",
      "list",
    );
  return songs
    .map(
      (s, i) =>
        `<div class="playlist-row">
          <input type="checkbox" data-select="playlist" data-id="${h(s.id)}" aria-label="选择 ${h(s.name)}" ${selected.has(s.id) ? "checked" : ""}>
          <span class="playlist-number">${String(i + 1).padStart(2, "0")}</span>
          ${coverHTML(s)}
          <div class="song-copy"><button class="song-title" data-detail="${h(s.id)}">${h(s.name)}</button><span class="song-subtitle">${h(s.mapper)} · ${duration(s.duration)}</span></div>
          <button class="icon-button" data-reorder="${i}" data-direction="-1" ${i === 0 ? "disabled" : ""} title="上移" aria-label="上移 ${h(s.name)}">↑</button>
          <button class="icon-button" data-reorder="${i}" data-direction="1" ${i === songs.length - 1 ? "disabled" : ""} title="下移" aria-label="下移 ${h(s.name)}">↓</button>
          <button class="icon-button" data-remove="${i}" title="从当前歌单移除" aria-label="移除 ${h(s.name)}">×</button>
        </div>`,
    )
    .join("");
}
export function detailsHTML(song, local = !!song.localSources?.length) {
  const listen = validMedia(song.preview)
    ? `<button class="button secondary" data-preview="${h(song.id)}">试听</button>`
    : "";
  const actions = local
    ? `${gamePreviewButton(song, "button primary")} ${listen} `
    : "";
  return `${coverHTML(song)}<h2>${h(song.name)}</h2><span class="tag">${h(song.id)}</span> <span class="tag blue">${h(song.mapper)}</span><p>${h(song.description || "本地歌曲暂无在线介绍，可在“设置与工具”中更新曲库在线信息。")}</p><table><thead><tr><th>模式 / 难度</th><th>密度</th><th>飞行速度</th><th>星级</th><th>组件</th></tr></thead><tbody>${(song.diffs || []).map((d) => `<tr><td>${h(d.characteristic)} / ${h(d.difficulty)}</td><td>${d.nps != null ? Number(d.nps).toFixed(2) : "—"}</td><td>${h(d.njs ?? "—")}</td><td>${h(d.stars ?? d.ssStars ?? "—")}</td><td>${["ne", "me", "chroma", "cinema"].filter((k) => d[k]).join(", ") || "无要求"}</td></tr>`).join("")}</tbody></table>${actions}${/^[a-f0-9]+$/i.test(song.id) ? `<button class="button secondary" data-external="https://beatsaver.com/maps/${h(song.id)}">在 BeatSaver 查看歌曲 ↗</button>` : ""}${sourceDetails(song)}`;
}
