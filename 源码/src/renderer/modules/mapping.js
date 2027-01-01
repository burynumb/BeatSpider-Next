import { inspectFields, mapRows } from "../../core/mapping.mjs";
import { versionOf } from "../../core/filters.mjs";

const songFields = [
  ["id", "歌曲 ID", "string", "key"],
  ["hash", "版本 Hash", "string", "versions[].hash"],
  ["songName", "歌名", "string", "metadata.songName", "title", "name"],
  ["levelAuthorName", "谱师", "string", "metadata.levelAuthorName", "mapper"],
  ["songAuthorName", "歌曲作者", "string", "metadata.songAuthorName", "artist"],
  ["bpm", "BPM", "number", "metadata.bpm"],
  ["duration", "时长（秒）", "number", "metadata.duration"],
  ["tags", "标签数组", "array"],
  ["automapper", "自动制谱", "boolean"],
  ["upvotes", "点赞数", "number", "stats.upvotes"],
  ["downvotes", "点踩数", "number", "stats.downvotes"],
  ["score", "综合评分", "number", "stats.score"],
  ["diffs", "难度数组", "array", "versions[].diffs", "difficulties"],
];
const diffFields = [
  ["diff.characteristic", "模式", "string"],
  ["diff.difficulty", "难度", "string"],
  ["diff.nps", "NPS（块/秒）", "number"],
  ["diff.stars", "ScoreSaber 星级", "number"],
  ["diff.ssStars", "备用星级 ssStars", "number"],
];
const labels = new Map([...songFields, ...diffFields].map(([key, name]) => [key, name]));
const types = { string: "文本", number: "数字", boolean: "布尔", array: "数组" };

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function option(select, value, text) {
  add(select, "option", text).value = value;
}

function describe({ path, type, sample }) {
  const value = Array.isArray(sample) ? `${sample.length} 项` : String(sample ?? "");
  return `${path} · ${types[type] || type}  ${value.slice(0, 48)}`;
}

// inspectFields describes all arrays, but only versions[] has a selection
// rule. A chart path is relative to the chosen difficulty array.
const selectable = (field) => field.path.split(".").every(
  (part) => !part.includes("[]") || part === "versions[]",
);

function showPreview(panel, rows, missing) {
  const song = rows.find((row) => versionOf(row).diffs?.length) || rows[0];
  if (!song) return;
  const version = versionOf(song), diff = version.diffs?.[0];
  const meta = song.metadata || {}, stats = song.stats || {};
  add(panel, "h3", meta.songName || song.name || "歌名未知");
  add(panel, "p", [
    `歌曲 ID  ${song.id || "未知"}`,
    `Hash  ${version.hash || "未知"}`,
    `谱师  ${meta.levelAuthorName || "未知"}`,
    `歌曲作者  ${meta.songAuthorName || "未知"}`,
    `BPM  ${meta.bpm ?? "未知"}    评分  ${stats.score == null ? "未知" : +(stats.score * 100).toFixed(2) + "%"}`,
    `点赞  ${stats.upvotes ?? "未知"}    点踩  ${stats.downvotes ?? "未知"}`,
    `标签  ${song.tags?.join("、") || "—"}`,
  ].join("\n"));
  add(panel, "h3", "谱面样例");
  add(panel, "p", diff
    ? `${diff.characteristic || "模式未知"} · ${diff.difficulty || "难度未知"}\nNPS  ${diff.nps ?? "未知"}    星级  ${diff.stars ?? diff.ssStars ?? "未知"}`
    : "样本未发现难度数据，无法按 NPS 筛选。");
  if (!rows.some((row) => versionOf(row).hash))
    add(panel, "p", "样本未发现 Hash，无法精确匹配版本。");
  const yes = rows.filter((row) => row.automapper === true).length;
  const no = rows.filter((row) => row.automapper === false).length;
  add(panel, "h3", "自动制谱");
  add(panel, "p", `是 ${yes} · 否 ${no} · 未知 ${rows.length - yes - no}`);
  const counts = Object.entries(missing).filter(([key, count]) => labels.has(key) && count > 0)
    .map(([key, count]) => `${labels.get(key) || key} ${count}`);
  if (counts.length) add(panel, "p", "抽样缺失  " + counts.join(" · "));
}

export async function editMapping(data, current, source) {
  const rows = data.length <= 50 ? data : data.slice(0, 50);
  const fields = inspectFields(rows);
  const choices = fields.filter(selectable);
  const dialog = document.createElement("dialog");
  dialog.className = "mapping";
  dialog.setAttribute("aria-label", "数据源字段映射");
  const header = add(dialog, "header"), title = add(header, "div");
  add(title, "h2", "数据源字段映射");
  add(title, "p", source || "当前来源").title = source || "";
  const auto = add(header, "button", "重新识别", "button secondary small");
  const body = add(dialog, "div", null, "mapping-body");
  const form = add(body, "div", null, "mapping-fields");
  const panel = add(body, "div", null, "mapping-preview");
  panel.setAttribute("aria-live", "polite");
  const footer = add(dialog, "footer");
  const reset = add(footer, "button", "恢复内置格式", "button ghost small");
  const cancel = add(footer, "button", "取消", "button secondary push-right");
  const save = add(footer, "button", "保存映射", "button primary");
  const controls = new Map();
  function control(key, name, tag = "select") {
    const node = add(add(form, "label", name), tag);
    node.name = key;
    controls.set(key, node);
    return node;
  }
  add(form, "p", "BeatSpider 导出的缓存可直接用内置格式，其他 JSON 文件的列名不同时，在每个歌曲字段旁选出对应的列名。");
  const guide = add(form, "details");
  add(guide, "summary", "看例子：怎么选列、核对评分？", "text-button");
  add(guide, "p", "假设文件用 key 存歌曲编号、title 存歌名、rating 存评分，就在「歌曲 ID」选 key，「歌名」选 title，「综合评分」选 rating。");
  add(guide, "p", "同样是 80% 的评分，文件写 0.8 就选「0 – 1」，写 80 就选「0 – 100」。");
  add(guide, "p", "在「抽样预览」找同一首歌，对照原文件检查编号、歌名和评分，确认一致后点「保存映射」。");
  add(form, "h3", "歌曲字段");
  add(form, "p", "选择路径查看样例。Hash 需为 40 位十六进制，不能用歌曲 ID 代替。");
  const sourceVersion = control("sourceVersion", "来源结构版本", "input");
  sourceVersion.placeholder = "可选，如 v2";
  const version = current?.sourceVersion ?? rows.sourceVersion;
  sourceVersion.value = String(version ?? "");
  if (rows.sourceVersion != null)
    add(form, "p", "本次来源结构版本为 " + rows.sourceVersion);
  for (const [key, name] of songFields) {
    if (key === "diffs") {
      const scale = control("scoreScale", "原始评分单位");
      option(scale, "fraction", "0 – 1  （0.8 显示为 80%）");
      option(scale, "percent", "0 – 100  （80 显示为 80%）");
      add(form, "h3", "难度字段");
      add(form, "p", "先选择数组，再选择数组内每张谱面的字段。");
    }
    control(key, name);
  }
  for (const [key, name] of diffFields) control(key, name);

  function populate(specs, choices, saved) {
    for (const [key, , type, ...aliases] of specs) {
      const select = controls.get(key);
      select.replaceChildren();
      option(select, "", key === "id" ? "默认读取 id" : "不映射");
      const available = choices.filter((f) => f.type === type &&
        (key !== "hash" || /^[a-f\d]{40}$/i.test(f.sample)));
      for (const field of available) option(select, field.path, describe(field));
      const standard = key.replace(/^diff\./, "");
      const names = aliases[0]?.includes(".")
        ? [aliases[0], standard, ...aliases.slice(1)]
        : [standard, ...aliases];
      const path = saved ? saved[key] : names.find((p) => available.some((f) => f.path === p));
      const stale = Boolean(path && !available.some((f) => f.path === path));
      if (stale)
        option(select, path, `${path} · 抽样未发现或类型已变`);
      select.setAttribute("aria-invalid", String(stale));
      select.value = path || "";
    }
  }
  function populateDiffs(saved) {
    const path = controls.get("diffs").value;
    const available = choices.some((f) => f.path === path && f.type === "array");
    const prefix = path + "[].";
    const relative = fields.filter((f) => f.path.startsWith(prefix))
      .map((f) => ({ ...f, path: f.path.slice(prefix.length) })).filter(selectable);
    populate(diffFields, relative, saved);
    for (const [key] of diffFields) {
      const select = controls.get(key);
      select.disabled = !available && !select.value;
    }
  }
  let original;
  function load(saved) {
    original = saved;
    populate(songFields, choices, saved);
    controls.get("scoreScale").value = saved?.scoreScale || "fraction";
    populateDiffs(saved);
    preview();
  }
  function preview() {
    panel.replaceChildren();
    add(panel, "h3", `抽样预览 · ${rows.length} 条`);
    add(panel, "p", "仅检查当前样本，完整结果以全部数据处理为准。");
    const mapping = { ...original };
    for (const [key, input] of controls) {
      const value = input.value.trim();
      if (value) mapping[key] = value;
      else delete mapping[key];
    }
    if (rows.sourceVersion != null && mapping.sourceVersion === String(rows.sourceVersion))
      mapping.sourceVersion = rows.sourceVersion;
    else if (version != null && mapping.sourceVersion === String(version))
      mapping.sourceVersion = version;
    // An empty path dictionary switches the core back to all built-in fields.
    // Here, clearing optional fields should leave just the default song ID.
    mapping.id ||= "id";
    save.disabled = true;
    try {
      const result = mapRows(rows, mapping, { sample: !!data.partial || data.length > rows.length });
      const errors = [...result.errors];
      if (!result.rows.length && !errors.length) errors.push("样本没有可识别的歌曲。");
      if (errors.length) {
        add(panel, "h3", "请检查字段路径与类型", "mapping-error");
        add(panel, "p", errors.join("\n"), "mapping-error");
        return;
      }
      showPreview(panel, result.rows, result.missing);
      save.disabled = false;
      return mapping;
    } catch (error) {
      add(panel, "p", error.message, "mapping-error");
    }
  }
  load(current && Object.keys(current).length ? current : null);
  auto.onclick = () => load(null);
  form.onchange = (event) => {
    event.target.setAttribute("aria-invalid", "false");
    if (event.target === controls.get("diffs")) populateDiffs(null);
    preview();
  };
  sourceVersion.oninput = preview;
  let result;
  reset.onclick = () => { result = null; dialog.close(); };
  cancel.onclick = () => dialog.close();
  save.onclick = () => {
    result = preview();
    if (result) dialog.close();
  };
  document.body.append(dialog);
  try {
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
    return result;
  } finally {
    dialog.remove();
  }
}
