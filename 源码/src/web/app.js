// The same bundled script runs as a local Blob worker and in the window.
async function readJSON(file, limit, label) {
  if (file.size > limit) throw new Error(label + "过大，请用桌面版处理。");
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(label + "读取失败，请检查 UTF-8 编码和 JSON 格式。");
  }
}

function readPreset(data) {
  if (data?.version != null && ![4, 5].includes(data.version))
    throw new Error("不支持此配置版本。");
  let rule = data?.rule ?? data;
  if (data?.rule == null && data?.filters) {
    const config = data.filters;
    const defaults = filters.defaultFilters();
    if (typeof config !== "object" || Array.isArray(config) ||
        Object.keys(config).some((key) => !Object.hasOwn(defaults, key)) ||
        Object.keys(config.ranges ?? {}).some((key) => !filters.RANGE_FIELDS.some(([id]) => id === key)))
      throw new Error("无法识别普通筛选条件。");
    const issues = filters.validateFilters(config);
    if (issues.length) throw new Error(issues.join("；"));
    rule = rules.fromFilters(config);
  }
  const errors = rules.validateRule(rule);
  if (errors.length) throw new Error(errors.slice(0, 3).join("；"));
  function needsNetwork(node) {
    return node.legacy?.cover?.enabled || (node.all ?? node.any)?.some(needsNetwork);
  }
  if (needsNetwork(rule)) throw new Error("封面识别需要联网，请移除该条件后再导入。");
  return { rule, fields: data.mapping };
}

function filterSongs(data, { rule, fields }) {
  if (Array.isArray(data?.songs))
    throw new Error("歌单只有曲目索引，缺少难度信息。请选择元数据 JSON。");
  const input = mapping.rowsFor(data);
  if (!input.length) throw new Error("未找到曲目，请选择包含元数据的 JSON 列表。");
  if (input.length > 10000) throw new Error("超过 10,000 条，请用桌面版处理。");
  const { rows, errors } = mapping.mapRows(data, fields);
  if (errors.length) throw new Error(errors.slice(0, 3).join("；"));
  if (rows.every((row) => !row.versions && !row.metadata && !row.stats && !row.tags))
    throw new Error("缺少歌曲和版本信息，请选择元数据 JSON。");
  const matches = [], seen = new Map();
  let unknown = 0, repeated = 0;
  for (const map of rows) {
    const key = String(map.id).toLowerCase(), hash = filters.versionOf(map).hash?.toLowerCase();
    if (seen.has(key)) {
      if (seen.get(key) !== hash) throw new Error("同一 ID 有不同版本，请在桌面版核对。");
      repeated++;
      continue;
    }
    seen.set(key, hash);
    const { status, difficulties } = rules.evaluateRule(map, rule);
    if (status === "unknown") unknown++;
    if (status !== "match") continue;
    matches.push({
      id: map.id, hash: filters.versionOf(map).hash, aliasIds: map.aliasIds,
      name: map.metadata?.songName || map.name || map.id,
      mapper: map.metadata?.levelAuthorName || "",
      difficulties,
    });
  }
  const { ready, duplicates, missing, conflicts } = playlist.planExport(matches);
  if (missing.length || conflicts.length)
    throw new Error(`缺少版本 Hash ${missing.length} 首，身份冲突 ${conflicts.length} 组。请先在桌面版核对。`);
  const title = rule.name || "离线筛选";
  const parts = playlist.exportParts(ready, { title });
  if (parts.length > 1) throw new Error("歌单需要分卷，请用桌面版处理。");
  return { title, total: rows.length, ready, duplicates: duplicates + repeated, unknown, content: parts[0] };
}

async function compute({ file, preset }) {
  if (!preset) return readPreset(await readJSON(file, 256 * 1024, "规则文件（上限 256 KiB）"));
  return filterSongs(await readJSON(file, 8 * 1024 * 1024, "元数据（上限 8 MiB）"), preset);
}

function startPage() {
  const get = (id) => document.getElementById(id);
  const metadata = get("metadata"), config = get("config"), download = get("download");
  const source = new Blob([get("app").textContent], { type: "text/javascript" });
  const workerURL = URL.createObjectURL(source);
  let worker, preset, last, shown, previous;

  function status(message, error = false) {
    get("status").textContent = message;
    get("status").className = error ? "error" : "";
  }

  function setPreset(next, hint) {
    preset = next;
    get("ruleName").textContent = next.rule.name || "自定义规则";
    get("ruleHint").textContent = hint + (next.fields ? " · 已使用字段映射" : "");
  }

  function usePractice() {
    setPreset({ rule: examples.practice() }, "评分至少 80% 的标准双手谱。动漫曲每秒最多 4 块，技术谱每秒至少 6 块。");
  }

  function more() {
    for (const song of last.ready.slice(shown, shown + 100)) {
      const tr = document.createElement("tr");
      const detail = document.createElement("p");
      detail.textContent = [song.id, song.mapper].filter(Boolean).join(" · ");
      for (const value of [++shown, song.name, song.difficulties.join("、") || "—", song.hash]) {
        const td = document.createElement("td");
        td.textContent = value;
        tr.append(td);
      }
      tr.children[1].append(detail);
      get("results").append(tr);
    }
    get("more").hidden = shown >= last.ready.length;
  }

  function display(result, file, demo = false) {
    const { ready, content, title, total, unknown, duplicates } = result;
    if (!demo) previous = { result, name: file.name };
    get("restore").hidden = !demo || !previous;
    const url = !demo && content && URL.createObjectURL(new Blob([content], { type: "application/json" }));
    if (download.href) URL.revokeObjectURL(download.href);
    download.hidden = !url;
    download.removeAttribute("href");
    if (url) {
      download.href = url;
      download.download = title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) + ".bplist";
    }
    last = result;
    shown = 0;
    get("source").textContent = file.name + " · " + title;
    get("summary").textContent = `读取 ${total} 首 · 命中去重后 ${ready.length} 首 · 重复 ${duplicates} · 待确认 ${unknown}`;
    get("empty").textContent = "没有可导出的曲目，请调整筛选条件。";
    get("empty").hidden = !!ready.length;
    get("list").hidden = !ready.length;
    get("list").scrollTop = 0;
    get("results").replaceChildren();
    more();
  }

  function stop(message, error = false) {
    worker?.terminate();
    worker = null;
    get("controls").disabled = false;
    get("cancel").hidden = true;
    status(message + (last ? " 已保留上次结果。" : ""), error);
  }

  function run(file, importing = false, demo = false) {
    if (!file || worker) return;
    get("controls").disabled = true;
    get("cancel").hidden = false;
    status(importing ? "正在校验规则…" : "正在读取并筛选…");
    try {
      const task = worker = new Worker(workerURL);
      task.onerror = () => {
        if (worker === task) stop("后台计算失败，请检查文件或改用桌面版。", true);
      };
      task.onmessage = ({ data }) => {
        if (worker !== task) return;
        if (data.error) return stop(data.error, true);
        if (importing) {
          setPreset(data.result, file.name);
          stop("规则已导入，请开始筛选。");
        } else {
          stop("");
          display(data.result, file, demo);
          status(demo
            ? "示例中，A 是每秒 3 块的动漫曲，D 是每秒 7 块的技术谱。两首都符合练习包条件。你自己的筛选设置没有改变。"
            : "已完成。待确认曲目不计入歌单。");
        }
      };
      task.postMessage({ file, preset: importing ? null : demo ? { rule: examples.practice() } : preset });
    } catch {
      stop("无法创建离线计算任务，请使用支持 Web Worker 的浏览器。", true);
    }
  }

  usePractice();
  get("restore").onclick = () => {
    if (!previous || worker) return;
    display(previous.result, previous);
    status("已返回上次结果。修改过条件的话，请重新筛选。");
  };
  get("example").onclick = () => {
    const data = new Blob([JSON.stringify(examples.practiceMaps())], { type: "application/json" });
    data.name = "示例 · 仅练习";
    run(data, false, true);
  };
  metadata.onchange = () => {
    get("run").disabled = !metadata.files.length;
    status(metadata.files.length ? "文件已选择，请开始筛选。" : "请选择元数据文件。");
  };
  config.onchange = () => {
    run(config.files[0], true);
    config.value = "";
  };
  get("practice").onclick = () => {
    usePractice();
    status("已选择练习包，请开始筛选。");
  };
  get("edit").onclick = async () => {
    const rule = await editor.editRule(preset.rule);
    if (rule === undefined) return;
    setPreset({ ...preset, rule: rule ?? rules.fromFilters({}) }, rule ? "自定义组合条件" : "不限条件");
    status("条件已更新，请重新筛选。");
  };
  get("run").onclick = () => run(metadata.files[0]);
  get("cancel").onclick = () => stop("已取消。");
  get("more").onclick = more;
}

if (typeof document === "undefined") {
  self.onmessage = async ({ data }) => {
    try {
      self.postMessage({ result: await compute(data) });
    } catch (error) {
      self.postMessage({ error: error.message || "文件格式有误。" });
    }
  };
} else startPage();
