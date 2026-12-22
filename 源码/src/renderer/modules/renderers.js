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
export function songsHTML(songs, selected, scope, page = 0) {
  if (!songs.length)
    return emptyHTML(
      scope === "library" ? "这里还没有歌曲" : "等待下一首好歌",
      scope === "library"
        ? "选择存放 ZIP 歌曲包或歌曲文件夹的目录，然后点击“重新扫描”。"
        : "先选择歌曲来源和筛选条件，再点击“开始查找”。",
      scope === "library" ? "library" : "search",
    );
  const size = 30,
    current = Math.min(page, Math.max(0, Math.ceil(songs.length / size) - 1)),
    rows = songs.slice(current * size, (current + 1) * size);
  return `<table class="songs-table"><thead><tr><th></th><th>歌曲 / 谱师</th><th>时长</th><th>块/秒</th><th>评分</th><th></th></tr></thead><tbody>${rows
    .map((s) => {
      const nps = (s.diffs || [])
        .map((d) => d.nps)
        .filter((n) => n != null && Number.isFinite(Number(n)));
      const npsText = nps.length
        ? `${Math.min(...nps).toFixed(1)}–${Math.max(...nps).toFixed(1)}`
        : "—";
      return `<tr><td><input type="checkbox" data-select="${scope}" data-id="${h(s.id)}" aria-label="选择 ${h(s.name)}" ${selected.has(s.id) ? "checked" : ""}></td><td><div class="song-cell">${coverHTML(s)}<div class="song-copy"><button class="song-title" title="${h(s.name)}" data-detail="${h(s.id)}">${h(s.name)}</button><span class="song-subtitle">${h(s.mapper || "未知谱师")}${s.local ? " · 本地" : ""}</span></div></div></td><td>${duration(s.duration)}<span class="song-subtitle">${s.bpm != null ? h(s.bpm) + " BPM" : ""}</span></td><td>${npsText}${s.ranked ? '<br><span class="tag amber">排位曲</span>' : ""}</td><td>${s.score != null ? `<span class="score">${(s.score * 100).toFixed(1)}%</span>` : '<span class="muted">未知</span>'}</td><td>${validMedia(s.preview) ? `<button class="text-button" data-preview="${h(s.id)}" aria-label="试听 ${h(s.name)}">试听</button>` : `<button class="text-button" data-detail="${h(s.id)}">详情</button>`}</td></tr>`;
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
export function playlistHTML(songs) {
  if (!songs.length)
    return emptyHTML(
      "把喜欢的歌曲加进来",
      "在搜索结果或本地曲库中勾选歌曲，点击“加入我的歌单”。也可以打开已有的 .bplist。",
      "list",
    );
  return songs
    .map(
      (s, i) =>
        `<div class="playlist-row"><span class="playlist-number">${String(i + 1).padStart(2, "0")}</span>${coverHTML(s)}<div class="song-copy"><button class="song-title" data-detail="${h(s.id)}">${h(s.name)}</button><span class="song-subtitle">${h(s.mapper)} · ${duration(s.duration)}</span></div><button class="icon-button" data-reorder="${i}" data-direction="-1" ${i === 0 ? "disabled" : ""} title="上移" aria-label="上移 ${h(s.name)}">↑</button><button class="icon-button" data-reorder="${i}" data-direction="1" ${i === songs.length - 1 ? "disabled" : ""} title="下移" aria-label="下移 ${h(s.name)}">↓</button><button class="icon-button" data-remove="${i}" title="从当前歌单移除" aria-label="移除 ${h(s.name)}">×</button></div>`,
    )
    .join("");
}
export function detailsHTML(song) {
  return `${coverHTML(song)}<h2>${h(song.name)}</h2><span class="tag">${h(song.id)}</span> <span class="tag blue">${h(song.mapper)}</span><p>${h(song.description || "本地歌曲暂无在线介绍，可在“设置与工具”中更新曲库在线信息。")}</p><table><thead><tr><th>模式 / 难度</th><th>密度</th><th>飞行速度</th><th>星级</th><th>组件</th></tr></thead><tbody>${(song.diffs || []).map((d) => `<tr><td>${h(d.characteristic)} / ${h(d.difficulty)}</td><td>${d.nps != null ? Number(d.nps).toFixed(2) : "—"}</td><td>${h(d.njs ?? "—")}</td><td>${h(d.stars ?? d.ssStars ?? "—")}</td><td>${["ne", "me", "chroma", "cinema"].filter((k) => d[k]).join(", ") || "无要求"}</td></tr>`).join("")}</tbody></table>${/^[a-f0-9]+$/i.test(song.id) ? `<button class="button secondary" data-external="https://beatsaver.com/maps/${h(song.id)}">在 BeatSaver 查看歌曲 ↗</button>` : ""}${song.localPath ? `<p>本地位置：${h(song.localPath)}</p>` : ""}`;
}
