import { planExport, diffPlaylist, exportParts } from "../../core/playlist-export.mjs";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function modal(title) {
  if (!document.querySelector('link[href$="/playlist-review.css"]')) {
    const link = element("link");
    link.rel = "stylesheet";
    link.href = new URL("../styles/playlist-review.css", import.meta.url).href;
    document.head.append(link);
  }
  const dialog = element("dialog", "", "playlist-review");
  dialog.setAttribute("aria-label", title);
  const body = element("div", "", "review-body");
  const actions = element("div", "", "button-group");
  const cancel = element("button", "取消", "button ghost");
  const confirm = element("button", "确认导出", "button primary");
  actions.append(cancel, confirm);
  dialog.append(element("h2", title), body, actions);
  let result = null;
  function finish(value) {
    result = value;
    dialog.close();
  }
  cancel.onclick = () => finish(null);
  function show() {
    return new Promise((resolve) => {
      dialog.onclose = () => {
        dialog.remove();
        resolve(result);
      };
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  return { body, actions, confirm, finish, show };
}

function checkbox(text, checked = false) {
  const input = element("input");
  input.type = "checkbox";
  input.checked = checked;
  const label = element("label", "", "check-label");
  label.append(input, text);
  return { input, label };
}

const idOf = (s) => String(s.originalRef?.id || s.originalRef?.key || s.id || s.key || "").trim().toLowerCase();
const hashOf = (s) => String(s.originalRef?.hash || s.hash || "").trim().toUpperCase();
function describe(song) {
  return [
    song.name, song.mapper, idOf(song), hashOf(song) || "缺少标准 Hash",
    song.manual && "手工添加", song.source || song.originalRef?.source,
    song.versionStatus === "conflict" && "身份冲突，请先核对原引用",
  ].filter(Boolean).join(" · ");
}

export async function chooseVersions(songs) {
  return selectVersions(songs, planExport(songs));
}

function selectVersions(songs, { conflicts, missing }) {
  if (!conflicts.length) return songs;
  const { body, confirm, finish, show } = modal("选择歌单版本");
  confirm.textContent = "使用所选版本";
  confirm.disabled = true;
  const blocked = conflicts.some((group) =>
    group.songs.every((song) => song.versionStatus === "conflict"));
  body.append(element("p", blocked
    ? "歌曲 ID 和版本标识（Hash）对不上，无法选版。请点“取消”，回到原歌单核对。"
    : `共 ${conflicts.length} 组冲突。先看歌名和谱师，再对照原歌单的版本标识（Hash），每组选一个。不确定可点“取消”。`));
  const choices = new Map();
  conflicts.forEach(({ id, songs: options }, index) => {
    const group = element("fieldset");
    group.append(element("legend", `冲突 · ${id}`));
    for (const song of options) {
      const { label, input } = checkbox(describe(song));
      input.type = "radio";
      input.name = `version-${index}`;
      input.disabled = song.versionStatus === "conflict";
      input.onchange = () => {
        choices.set(index, song);
        confirm.disabled = choices.size !== conflicts.length;
      };
      group.append(label);
    }
    body.append(group);
  });
  confirm.onclick = () => {
    // An unselected version may have duplicates hidden by the planner.
    const grouped = new Set(), keep = new Set(missing);
    for (const { songs } of conflicts) {
      for (const song of songs) grouped.add(hashOf(song));
    }
    const selected = new Map([...choices.values()].map((s) => [hashOf(s), idOf(s)]));
    finish(songs.filter((s) => keep.has(s) || !grouped.has(hashOf(s)) ||
      (s.versionStatus !== "conflict" && selected.get(hashOf(s)) === idOf(s))));
  };
  return show();
}

// Render large lists only on demand. Keep selections when a section is collapsed.
function section(title, songs, render = describe) {
  const details = element("details");
  details.append(element("summary", `${title} · ${songs.length} 首`));
  details.ontoggle = () => {
    if (!details.open) return;
    details.ontoggle = null;
    const list = element("ol");
    for (const [index, song] of songs.entries()) {
      const item = element("li");
      item.append(render(song, index));
      list.append(item);
    }
    details.append(list);
  };
  return details;
}

function changes(body, previous, songs, complete, refresh) {
  const before = planExport(previous);
  const old = Symbol("previous");
  const diff = diffPlaylist(previous.map((s) => ({ ...s, [old]: true })), songs, complete);
  // The core emits changed versions in previous order. All other old entries
  // appear in one of these three buckets and retain their original position.
  const retained = new Set([...diff.unchanged, ...diff.absent, ...diff.uncertain]
    .filter((s) => s[old]).map(hashOf));
  const oldVersions = before.ready.filter((s) => !retained.has(hashOf(s)));
  const updates = new Map(diff.changed.map((s, i) => [hashOf(oldVersions[i]), s]));
  const ignored = new Set();
  function option(song, text) {
    const { input, label } = checkbox(text, true);
    input.onchange = () => {
      if (input.checked) ignored.delete(song);
      else ignored.add(song);
      refresh();
    };
    return label;
  }
  body.append(
    element("p", [
      "和上次歌单对比，原有曲目顺序不变。",
      diff.added.length && "勾选的新歌排在末尾。",
      diff.changed.length && "展开“版本变化”对照新旧 Hash，取消勾选可保留旧版。",
      diff.absent.length && "“此次未命中”的歌默认保留，取消勾选才会移出本次导出。",
    ].filter(Boolean).join("")),
    section("新增 · 勾选加入", diff.added, (s) => option(s, describe(s))),
    section("版本变化 · 勾选更新", diff.changed, (s, i) =>
      option(s, `原版 ${hashOf(oldVersions[i])} → ${describe(s)}`)),
    section("未变化（含手工项）", diff.unchanged),
    section("此次未命中 · 勾选保留", diff.absent, (s) => option(s, describe(s))),
    section("待确认 · 保留原曲目", diff.uncertain),
  );
  return () => {
    const removed = new Set(diff.absent.filter((s) => ignored.has(s)).map(hashOf));
    const ordered = before.ready.filter((s) => !removed.has(hashOf(s))).map((s) => {
      const update = updates.get(hashOf(s));
      return update && !ignored.has(update) ? update : s;
    });
    return planExport([...ordered, ...diff.added.filter((s) => !ignored.has(s)), ...before.missing]);
  };
}

export async function reviewExport(songs, { previous = [], complete = true, details = {} } = {}) {
  const initial = planExport(songs);
  const selected = await selectVersions(songs, initial);
  if (!selected) return null;
  if (previous.length) {
    previous = await chooseVersions(previous);
    if (!previous) return null;
  }
  const plan = selected === songs ? initial : planExport(selected);
  const { body, actions, confirm, finish, show } = modal("导出预检");
  if (!complete)
    body.append(element("p", "结果不完整，未命中的旧曲目将保留。", "review-warning"));
  body.append(element("p", `本次 ${songs.length} 首 · 重复 ${initial.duplicates} 首 · 已选版 ${initial.conflicts.length} 组 · 缺少标准 Hash ${plan.missing.length} 首`));
  if (initial.duplicates || initial.conflicts.length)
    body.append(section("原始曲目与来源", songs));
  const build = previous.length ? changes(body, previous, selected, complete, refresh) : () => plan;
  const format = element("select");
  for (const [value, title] of [["bplist", "Beat Saber 歌单 (.bplist)"], ["hashes", "Hash 文本 (.txt)"]]) {
    const option = element("option", title);
    option.value = value;
    format.append(option);
  }
  format.value = "bplist";
  const label = element("label", "导出格式");
  label.append(format);
  const formatHint = element("p");
  formatHint.setAttribute("aria-live", "polite");
  const preview = element("div");
  const status = element("p");
  status.setAttribute("role", "status");
  const partial = checkbox("只导出有效项，并保存缺失清单");
  const resolve = element("button", "联网补全后再检查", "button secondary");
  actions.prepend(resolve);
  body.append(preview, partial.label, label, formatHint, status);
  let result;
  function refresh() {
    const current = build();
    const missing = previous.length ? [...new Set([...current.missing, ...plan.missing])] : plan.missing;
    const { ready } = current;
    result = { ready, format: format.value, missing, resolve: false };
    formatHint.textContent = format.value === "hashes"
      ? "每行一个版本标识（Hash），适合核对版本或交给支持 Hash 的工具。要导入游戏，请选歌单。"
      : "想在 Beat Saber 里按顺序找歌，就选歌单。歌单不含歌曲文件。";
    preview.replaceChildren(section("输出顺序", ready));
    if (missing.length) preview.append(section("缺失清单", missing), element("p",
      ready.length
        ? "缺少版本标识的歌暂时无法导出。可联网补全，或勾选下方选项跳过这些歌，稍后按清单补齐。"
        : "所有曲目都缺少版本标识。可联网补全，或点“取消”返回核对歌单。",
      "review-warning"));
    resolve.hidden = partial.label.hidden = !missing.length;
    confirm.disabled = true;
    if (current.conflicts.length || plan.conflicts.length) {
      preview.append(section("仍有冲突", current.conflicts.flatMap((c) => c.songs)));
      status.textContent = "请调整所选曲目或取消并核对引用。";
      return;
    }
    if (!ready.length) {
      status.textContent = "没有可导出的曲目。";
      return;
    }
    try {
      const parts = exportParts(ready, details, { format: format.value });
      status.textContent = `可导出 ${ready.length} 首 · 预计 ${parts.length} 卷`;
      confirm.disabled = !!missing.length && !partial.input.checked;
    } catch (error) {
      status.textContent = error.message;
    }
  }
  format.onchange = partial.input.onchange = refresh;
  confirm.onclick = () => finish(result);
  resolve.onclick = () => finish({ ...result, resolve: true });
  refresh();
  return show();
}
