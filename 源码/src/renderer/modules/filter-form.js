import { defaultFilters, RANGE_FIELDS } from "../../core/filters.mjs";
import { escapeHTML as h } from "./renderers.js";
const $ = (id) => document.getElementById(id);
const modes = [
  ["Standard", "标准双手"],
  ["OneSaber", "单手"],
  ["NoArrows", "无箭头"],
  ["90Degree", "90° 转向"],
  ["360Degree", "360° 转向"],
  ["Lightshow", "灯光欣赏"],
  ["Lawless", "自由谱面"],
];
const difficulties = [
  ["Easy", "简单"],
  ["Normal", "普通"],
  ["Hard", "困难"],
  ["Expert", "专家"],
  ["ExpertPlus", "专家+"],
];
const fieldChoices = [
  ["name", "标题"],
  ["song", "歌名"],
  ["author", "作者"],
  ["mapper", "谱师"],
  ["description", "介绍"],
];
export function initializeFilterForm() {
  const common = ["nps", "duration", "score", "stars"];
  const range = ([key, label, , unit]) =>
    `<div class="range-field"><label for="range-${key}-min">${h(label)}<span>${h(unit)}</span></label><div class="range-input"><input type="number" step="any" data-range="${key}" data-end="0" id="range-${key}-min" placeholder="最小" aria-label="${h(label)}最小值"><span>—</span><input type="number" step="any" data-range="${key}" data-end="1" placeholder="最大" aria-label="${h(label)}最大值"></div></div>`;
  $("commonRanges").innerHTML = RANGE_FIELDS.filter(([key]) =>
    common.includes(key),
  )
    .map(range)
    .join("");
  $("advancedRanges").innerHTML = RANGE_FIELDS.filter(
    ([key]) => !common.includes(key),
  )
    .map(range)
    .join("");
  $("modeChoices").innerHTML = modes
    .map(
      ([value, label]) =>
        `<label class="check-label" title="${value}"><input type="checkbox" data-filter-set="modes" value="${value}">${label} <small>${value}</small></label>`,
    )
    .join("");
  $("difficultyChoices").innerHTML = difficulties
    .map(
      ([value, label]) =>
        `<label class="check-label"><input type="checkbox" data-filter-set="difficulties" value="${value}">${label} <small>${value === "ExpertPlus" ? "Expert+" : value}</small></label>`,
    )
    .join("");
  $("textFieldChoices").innerHTML = fieldChoices
    .map(
      ([value, label]) =>
        `<label class="check-label"><input type="checkbox" data-text-field="${value}" checked>${label}</label>`,
    )
    .join("");
  $("modChoices").innerHTML = [
    ["ne", "Noodle Extensions"],
    ["me", "Mapping Extensions"],
    ["chroma", "Chroma"],
    ["cinema", "Cinema"],
  ]
    .map(
      ([key, name]) =>
        `<label>${name}<select data-mod="${key}"><option value="any">不限</option><option value="require">必须需要</option><option value="exclude">排除需要此组件的难度</option></select></label>`,
    )
    .join("");
}
export function showFilters(filters) {
  const defaults = defaultFilters(),
    f = {
      ...defaults,
      ...filters,
      cover: { ...defaults.cover, ...filters?.cover },
    };
  for (const key of [
    "modes",
    "difficulties",
    "textFields",
    "requireMods",
    "excludeMods",
  ])
    if (!Array.isArray(f[key])) f[key] = defaults[key];
  document
    .querySelectorAll("[data-range]")
    .forEach(
      (el) =>
        (el.value =
          f.ranges?.[el.dataset.range]?.[Number(el.dataset.end)] ?? ""),
    );
  document
    .querySelectorAll("[data-filter-set]")
    .forEach(
      (el) => (el.checked = (f[el.dataset.filterSet] || []).includes(el.value)),
    );
  document
    .querySelectorAll("[data-text-field]")
    .forEach(
      (el) => (el.checked = f.textFields.includes(el.dataset.textField)),
    );
  document
    .querySelectorAll("[data-mod]")
    .forEach(
      (el) =>
        (el.value = f.requireMods.includes(el.dataset.mod)
          ? "require"
          : f.excludeMods.includes(el.dataset.mod)
            ? "exclude"
            : "any"),
    );
  for (const [id, key] of [
    ["rankedFilter", "ranked"],
    ["autoFilter", "automapper"],
    ["filterText", "text"],
    ["textMode", "textMode"],
    ["includeTags", "includeTags"],
    ["excludeTags", "excludeTags"],
    ["tagIncludeMode", "tagIncludeMode"],
    ["tagExcludeMode", "tagExcludeMode"],
    ["uploaderId", "uploaderId"],
    ["uploaderName", "uploaderName"],
    ["fullSpread", "fullSpread"],
  ])
    $(id).value = f[key] ?? "";
  $("chineseFilter").checked = f.chinese;
  $("coverEnabled").checked = f.cover.enabled;
  for (const [id, key] of [
    ["coverInclude", "include"],
    ["coverExclude", "exclude"],
    ["coverIncludeMode", "includeMode"],
    ["coverExcludeMode", "excludeMode"],
    ["coverConfidence", "minConfidence"],
    ["coverExcludeConfidence", "excludeConfidence"],
  ])
    $(id).value = f.cover[key] ?? "";
}
export function readFilters() {
  const f = defaultFilters();
  document.querySelectorAll("[data-range]").forEach((el) => {
    if (!f.ranges[el.dataset.range]) f.ranges[el.dataset.range] = ["", ""];
    f.ranges[el.dataset.range][Number(el.dataset.end)] = el.value;
  });
  document
    .querySelectorAll("[data-filter-set]:checked")
    .forEach((el) => f[el.dataset.filterSet].push(el.value));
  f.textFields = [
    ...document.querySelectorAll("[data-text-field]:checked"),
  ].map((el) => el.dataset.textField);
  document.querySelectorAll("[data-mod]").forEach((el) => {
    if (el.value === "require") f.requireMods.push(el.dataset.mod);
    if (el.value === "exclude") f.excludeMods.push(el.dataset.mod);
  });
  for (const [id, key] of [
    ["rankedFilter", "ranked"],
    ["autoFilter", "automapper"],
    ["filterText", "text"],
    ["textMode", "textMode"],
    ["includeTags", "includeTags"],
    ["excludeTags", "excludeTags"],
    ["tagIncludeMode", "tagIncludeMode"],
    ["tagExcludeMode", "tagExcludeMode"],
    ["uploaderId", "uploaderId"],
    ["uploaderName", "uploaderName"],
    ["fullSpread", "fullSpread"],
  ])
    f[key] = $(id).value;
  f.chinese = $("chineseFilter").checked;
  f.cover.enabled = $("coverEnabled").checked;
  for (const [id, key] of [
    ["coverInclude", "include"],
    ["coverExclude", "exclude"],
    ["coverIncludeMode", "includeMode"],
    ["coverExcludeMode", "excludeMode"],
    ["coverConfidence", "minConfidence"],
    ["coverExcludeConfidence", "excludeConfidence"],
  ])
    f.cover[key] = $(id).value;
  return f;
}
export function presetFilters(name) {
  const f = defaultFilters();
  if (name !== "all") {
    f.automapper = "no";
    f.ranges.score = ["80", ""];
    f.ranges.duration = ["60", "240"];
    f.ranges.nps = {
      beginner: ["1", "4"],
      balanced: ["3", "6"],
      challenge: ["6", "10"],
    }[name] || ["", ""];
  }
  return f;
}
