import { practice, practiceMaps } from "../../core/practice.mjs";
import { evaluateRule } from "../../core/rules.mjs";
import { exportParts } from "../../core/playlist-export.mjs";

const $ = (id) => document.getElementById(id);
const dismissed = "beatspider:guide-v1";

// Only the built-in examples enter the exercise. No file dialogs or live search state.
function setupPractice(onFinish, openHelp) {
  const dialog = $("practiceDialog"), body = $("practiceBody"), next = $("practiceNext");
  const maps = practiceMaps();
  let stage, limit, selected, format;

  function draw() {
    $("practiceProgress").textContent = `第 ${stage} 步 / 共 3 步　·　离线练习`;
    $("practiceBack").disabled = stage === 1;
    next.disabled = false;
    if (stage === 1) {
      $("practiceTitle").textContent = "设一个条件，看看哪些歌会留下";
      $("practiceIntro").textContent = "先要求综合评分至少 80%，这 4 首都达标。再看下面两类，符合其中一类就留下。";
      body.innerHTML = `<div class="practice-rules">
        <label>动漫曲，每秒最多 <select id="practiceLimit" aria-label="动漫曲每秒最多切几块">
          <option value="4">4 块</option><option value="7">7 块</option>
        </select></label><span>或</span><strong>技术谱，每秒至少 6 块</strong></div>
        ${rows(false)}`;
      $("practiceLimit").value = String(limit);
      $("practiceLimit").onchange = (event) => {
        limit = Number(event.target.value);
        selected = null;
      };
      $("practiceTip").textContent = "每秒要切的方块数叫 NPS。数字越大，方块越密。试完可以返回，把 4 改成 7。";
      next.textContent = "筛选这 4 首";
    } else if (stage === 2) {
      $("practiceTitle").textContent = "看看为什么入选，再勾选想要的歌";
      $("practiceIntro").textContent = "以后用“组合条件”筛歌时，展开结果里的“命中原因”，就能看到哪些条件通过了。";
      body.innerHTML = rows(true);
      const update = () => {
        selected = new Set(Array.from(body.querySelectorAll("input:checked"), (el) => el.value));
        next.disabled = !selected.size;
        $("practiceTip").textContent = selected.size
          ? `符合条件 ${body.querySelectorAll("input").length} 首，已选 ${selected.size} 首。只有勾选的歌会放进练习歌单。`
          : "至少勾选一首，才能预览导出。";
      };
      body.querySelectorAll("input").forEach((el) => el.onchange = update);
      update();
      next.textContent = "预览导出";
    } else {
      $("practiceTitle").textContent = "选一种导出格式";
      $("practiceIntro").textContent = "平时做歌单选第一项就好。练习只预览内容，不会写入文件或下载歌曲。";
      body.innerHTML = `<label>导出格式<select id="practiceFormat">
        <option value="bplist">Beat Saber 歌单 (.bplist)</option>
        <option value="hashes">Hash 文本 (.txt)</option>
      </select></label>
      <p id="practiceMeaning"></p><div class="practice-preview">
        <strong id="practiceFile"></strong><div id="practiceContent"></div>
      </div>`;
      $("practiceFormat").value = format;
      $("practiceFormat").onchange = preview;
      preview();
      $("practiceTip").textContent = "自己试时，在“发现歌曲”点“组合条件” → “载入练习包” → “应用组合条件”。查找后勾选结果，再点“导出歌单或 Hash”。";
      next.textContent = "完成练习";
    }
    dialog.scrollTop = 0;
    $("practiceTitle").focus({ preventScroll: true });
  }

  function rows(showResults) {
    const rule = practice(limit);
    return `<table><thead><tr><th>示例歌曲</th><th>类型</th><th>每秒方块数</th>
      ${showResults ? "<th>筛选结果</th>" : ""}</tr></thead><tbody>` + maps.map((map) => {
      const anime = map.tags.includes("anime"), nps = map.versions[0].diffs[0].nps;
      const match = showResults && evaluateRule(map, rule).status === "match";
      const check = match ? `<input type="checkbox" value="${map.id}"
        ${!selected || selected.has(map.id) ? "checked" : ""}>` : "";
      const name = "测试曲 " + map.id.toUpperCase();
      const reason = anime ? (match ? `不超过 ${limit} 块` : `超过 ${limit} 块`)
        : (match ? "至少 6 块" : "不足 6 块");
      return `<tr><td>${match ? `<label>${check}${name}</label>` : name}</td>
        <td>${anime ? "动漫曲" : "技术谱"}</td><td>${nps} 块</td>
        ${showResults ? `<td class="${match ? "practice-pass" : "muted"}">${match ? "入选" : "跳过"} · ${reason}</td>` : ""}</tr>`;
    }).join("") + "</tbody></table>";
  }

  function preview() {
    format = $("practiceFormat").value;
    const songs = maps.filter((map) => selected.has(map.id)).map((map) => ({
      id: map.id, name: map.metadata.songName,
      mapper: map.metadata.levelAuthorName, hash: map.versions[0].hash,
    }));
    const [part] = exportParts(songs, { title: "我的练习歌单" }, { format });
    const list = format === "bplist";
    $("practiceMeaning").textContent = list
      ? "歌单记下曲目顺序和谱面版本，方便下次导入。歌曲文件需要另外下载。"
      : "Hash 是谱面版本的编号。清单每行一个编号，适合交给需要这些编号的工具。";
    $("practiceFile").textContent = `我的练习歌单.${list ? "bplist" : "txt"}　·　${songs.length} 首`;
    $("practiceContent").textContent = list
      ? JSON.parse(part).songs.map((song, i) => `${i + 1}.　${song.songName}　·　${song.levelAuthorName}`).join("\n")
      : part;
  }

  document.querySelectorAll("[data-start-guide]").forEach((button) => {
    button.onclick = () => {
      stage = 1;
      limit = 4;
      format = "bplist";
      selected = null;
      dialog.showModal();
      draw();
    };
  });
  $("exitPractice").onclick = () => dialog.close();
  $("practiceHelp").onclick = () => { dialog.close(); openHelp(); };
  $("practiceBack").onclick = () => { stage--; draw(); };
  next.onclick = () => {
    if (stage < 3) { stage++; draw(); }
    else { dialog.close(); onFinish(); }
  };
}

// Each destination only navigates and focuses. Starting an operation still requires a click.
const topics = [
  ["想一次找两类歌", "组合条件", "discover", "editRule",
    "点“组合条件”，再点“载入练习包”。“全部满足”表示每条都要符合，“任一满足”表示符合其中一条就行。改好后点“应用组合条件”，再查找。"],
  ["下次再用这套条件", "保存筛选方案", "discover", "saveConfig",
    "点“保存筛选方案”，下次用“导入筛选方案”打开。发给别人时用旁边的“分享方案”，它会清除来源输入和命名设置。"],
  ["用自己的歌曲资料筛歌", "数据缓存", "cache", "browseSource",
    "点“选择文件”打开 JSON 或 .bssnap 清单，再点“预检与合并缓存”。第一次选“仅本次筛选”。缓存只有歌曲资料，不含音频。"],
  ["文件里的歌名读不出来", "映射字段", "cache", "editMapping",
    "先选一份 JSON，点“映射字段”，告诉程序哪个字段代表歌名、谱师或版本。看过样本再应用。标准文件能正常读取时可以跳过。"],
  ["查找没结束，怎么接着找", "查找结果", "results", "resultsTitle",
    "点“继续查找”读取更多歌曲。看到“再显示”或“显示剩余”时，还有已找到的歌可以看。出错先点“查看失败项”，有可恢复的记录才会显示“重试可恢复项”。“待确认”表示资料不够判断。"],
  ["把选中的歌做成歌单", "导出歌单或 Hash", "results", "exportResults",
    "先勾选歌曲，再点“导出歌单或 Hash”。要做歌单就选 .bplist。Hash 标记谱面的具体版本，遇到版本冲突要先核对再选。"],
  ["对照旧歌单，看看多了哪些歌", "我的歌单", "playlist", "importPlaylist",
    "打开或导入旧歌单。回到“发现歌曲”查找并勾选结果，勾上“与我的歌单当前草稿比较”，再点“导出歌单或 Hash”。先看新增和版本变化，建议另存一份。"],
  ["整理电脑里已有的歌", "本地曲库", "library", "chooseLibrary",
    "点“添加文件夹”选曲库。以后点“重新扫描”，程序会复用未变化的资料。勾选“仅看重复”检查同一首歌的多份副本。"],
  ["保留一份资料，带到别的电脑", "保存本机缓存快照", "settings", "saveSnapshot",
    "快照是一份可离线打开的歌曲资料。保留“精简分享”，保存到空目录，把 .bssnap 清单和它列出的数据文件一起带走。"],
  ["更新某位谱师的歌", "联网更新谱师快照", "settings", "snapshotMapper",
    "填入谱师数字 ID 或主页，点“联网更新谱师快照”。中断后重试，选择相同的保存位置和文件名。首次更新中断时，可能还没有清单。"],
];

export function initializeGuide({ goPage, step, selectSource, model, toast }) {
  const welcome = $("guideWelcome");
  let hidden = false;
  try { hidden = localStorage.getItem(dismissed) === "1"; } catch {}
  welcome.classList.toggle("hidden", hidden);
  const dismiss = () => {
    welcome.classList.add("hidden");
    try { localStorage.setItem(dismissed, "1"); } catch {}
  };
  $("skipWelcome").onclick = dismiss;
  setupPractice(() => {
    dismiss();
    toast("练习完成。右上角的“使用指南”可以带你找到每个功能。");
  }, () => goPage("help"));
  $("comparePlaylist").addEventListener("change", (event) => {
    $("compareHint").classList.toggle("hidden", !event.target.checked);
  });

  let current, timer;
  function locate([, label, page, id]) {
    if (model.busy) return toast("正在查找歌曲，请等查找结束后再定位。");
    let message = `已定位到“${label}”。`;
    if (page === "results" && !model.results.length && (!model.searchSummary || id === "exportResults")) {
      page = "discover";
      id = "findSongs";
      message = "先查找歌曲。有结果后，勾选想要的歌就能导出。";
    } else if (id === "exportResults" && !model.selected.size) {
      id = "selectAllResults";
      message = "先逐首勾选或在这里全选，再点“导出歌单或 Hash”。";
    } else if (id === "resultsTitle") {
      if (model.searchSummary?.continueLabel) id = "continueSearch";
      else if (model.searchSummary?.report) id = "viewSearchFailures";
      else message = "这次没有可继续的记录。可以修改条件再查找。";
    }
    if (["discover", "cache", "results"].includes(page)) {
      goPage("discover");
      step(page === "results" ? 2 : 1);
      if (page === "cache") {
        selectSource("cache");
        if (id === "editMapping" && !$("sourceInput").value.trim()) {
          id = "browseSource";
          message = "先选择 JSON 文件，再点下面的“映射字段”。";
        }
      }
    } else goPage(page);
    clearTimeout(timer);
    current?.classList.remove("guide-target");
    current = $(id);
    current.scrollIntoView({ block: "center" });
    current.focus({ preventScroll: true });
    current.classList.add("guide-target");
    timer = setTimeout(() => current.classList.remove("guide-target"), 6500);
    toast(message);
  }

  const topicsBox = $("guideTopics");
  topicsBox.innerHTML = topics.map(([name, label, , , help], i) =>
    `<details name="guide-topic"><summary>${name}</summary><p>${help}</p>
      <button class="text-button" data-locate="${i}">带我去“${label}” →</button></details>`
  ).join("");
  topicsBox.querySelectorAll("button").forEach((button) => {
    button.onclick = () => locate(topics[button.dataset.locate]);
  });
}
