import { RULE_FIELDS, evaluateRule, validateRule } from "../../core/rules.mjs";
import { practice } from "../../core/practice.mjs";

const scopes = { map: "歌曲", version: "版本", diff: "谱面" };
const operators = {
  eq: "等于", ne: "不等于", gt: "大于", gte: "至少",
  lt: "小于", lte: "至多", contains: "包含", notContains: "不包含",
  in: "属于任一", regex: "正则匹配",
};
const modes = [["all", "全部满足"], ["any", "任一满足"]];
const leaf = (field, op, value) => ({ field, op, value });
const groupOf = (node) => node?.someDifficulty ?? node;
const children = (group) => group?.all ?? group?.any;
const title = (node) => groupOf(node).name || (node.someDifficulty ? "同一谱面" : "未命名组");

function element(tag, className, ...items) {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...items);
  return el;
}

function button(label, click, style = "secondary") {
  const el = element("button", "button small " + style, label);
  el.type = "button";
  el.onclick = click;
  return el;
}

function choice(label, options, value, change) {
  const el = element("select", "");
  el.ariaLabel = label;
  for (const [key, text] of options) {
    const option = element("option", "", text);
    option.value = key;
    el.append(option);
  }
  el.value = value;
  el.onchange = () => change(el.value);
  return el;
}

function input(label, value, change, numeric = false) {
  const el = element("input", "");
  el.ariaLabel = el.placeholder = label;
  el.type = numeric ? "number" : "text";
  el.step = "any";
  el.value = value ?? "";
  el.oninput = () => change(numeric && el.value !== "" ? el.valueAsNumber : el.value);
  return el;
}

function showSamples(panel, samples, rule) {
  if (!samples.length) {
    panel.replaceChildren("暂无样本。可以先点“应用组合条件”，再筛选歌曲核对结果。");
    return;
  }
  const labels = { match: "命中", miss: "未命中", unknown: "待确认" };
  const counts = { match: 0, miss: 0, unknown: 0 };
  const examples = [];
  for (const map of samples) {
    const { status, reasons, difficulties } = evaluateRule(map, rule);
    counts[status]++;
    if (examples.length >= 6) continue;
    const name = map.name || map.metadata?.songName || map.id || "未命名歌曲";
    const item = element("details", "",
      element("summary", "", `${labels[status]} · ${name}`),
    );
    if (difficulties.length)
      item.append(element("p", "", "命中谱面：" + difficulties.join("、")));
    for (const reason of reasons) item.append(element("p", "", reason));
    examples.push(item);
  }
  panel.replaceChildren(
    element("strong", "", `样本 ${samples.length} 首 · 命中 ${counts.match} · 待确认（缺字段等）${counts.unknown} · 未命中 ${counts.miss}`),
    element("p", "", "点歌名查看判断原因。待确认的歌曲不算命中。结果符合预期后，点“应用组合条件”。"),
    ...examples,
  );
}

export async function editRule(current, samples = []) {
  const initial = structuredClone(current ?? { name: "组合筛选", all: [] });
  const placeholder = initial.all?.length === 1 && initial.all[0].legacy;
  if (placeholder && !Object.keys(placeholder).length) initial.all = [];
  const path = [initial];
  let beforeExample, result;
  const dialog = element("dialog", "rule-editor");
  dialog.ariaLabel = "组合条件";
  const editor = element("div", "rule-body");
  const preview = element("div", "rule-preview");
  const guide = element("details", "",
    element("summary", "text-button", "怎样组合条件？"),
    element("p", "", "“全部满足”要求每项都符合，比如评分至少 80% 且有动漫标签。"),
    element("p", "", "“任一满足”只需符合一项，比如动漫曲或技术谱，符合两项也可以。"),
    element("p", "", "“存在一张谱面”会逐张检查。比如要找简单的标准双手谱，模式和难度必须在同一张谱面上符合要求。"),
  );
  const save = button("应用组合条件", () => finish(path[0]), "primary");
  const example = button("载入练习包", () => {
    if (beforeExample) {
      path.splice(0, path.length, beforeExample);
      beforeExample = undefined;
    } else {
      beforeExample = path[0];
      path.splice(0, path.length, practice());
    }
    example.textContent = beforeExample ? "还原载入前的规则" : "载入练习包";
    render();
  });

  function finish(value) {
    result = value;
    dialog.close();
  }

  function refresh() {
    const errors = validateRule(path[0]);
    save.disabled = errors.length > 0;
    if (errors.length) preview.replaceChildren(element("p", "rule-error", errors.join("；")));
    else showSamples(preview, samples, path[0]);
  }

  function condition(node, fields) {
    const field = fields.find((f) => f.key === node?.field);
    // Preserve migrated conditions and unsupported nodes verbatim until removed.
    if (node?.legacy) {
      const info = element("span", "muted", node.name || "旧版附加条件");
      if (node.legacy.text) info.append(" · 文字：" + node.legacy.text);
      if (node.legacy.chinese) info.append(" · 中文");
      if (node.legacy.cover?.enabled) info.append(" · 封面需要在线识别");
      return info;
    }
    if (!field) return element("span", "muted", "无法编辑此条件");
    const row = element("div", "rule-fields");
    const setValue = (value) => {
      node.value = value;
      refresh();
    };
    function valueControl() {
      const { op, value } = node;
      if (field.type === "boolean")
        return choice("条件值", [["true", "是"], ["false", "否"]], String(value), (v) => setValue(v === "true"));
      if (op === "in")
        return input("多项用逗号分隔", Array.isArray(value) ? value.join("，") : value,
          (text) => setValue(text.split(/[,，]/).map((v) => v.trim())));
      return input("条件值", value, setValue, field.type === "number");
    }
    row.append(
      choice("字段", fields.map((f) => [f.key, scopes[f.scope] + " · " + f.label]), field.key, (key) => {
        Object.assign(node, newCondition(fields.find((f) => f.key === key)));
        render();
      }),
      choice("比较方式", field.ops.map((op) => [op, operators[op] ?? op]), node.op, (op) => {
        if (op !== "in" && Array.isArray(node.value)) node.value = node.value.join("，");
        node.op = op;
        render();
      }),
      valueControl(),
      element("small", "muted", field.unit || ""),
    );
    return row;
  }

  function newCondition(field) {
    return leaf(field.key, field.ops[0], field.type === "boolean" ? true : "");
  }

  function render() {
    const group = groupOf(path.at(-1));
    const list = children(group);
    const diff = path.some((node) => node.someDifficulty);
    const fields = RULE_FIELDS.filter((f) => (f.scope === "diff") === diff);
    const crumbs = element("div", "rule-bar");
    path.forEach((node, i) => {
      if (i) crumbs.append("›");
      if (i === path.length - 1) crumbs.append(element("strong", "", title(node)));
      else crumbs.append(button(title(node), () => {
        path.length = i + 1;
        render();
      }, "text-button"));
    });
    const tip = beforeExample
      ? "点带 › 的组名查看条件，点上方的组名返回。看完可点“还原载入前的规则”。"
      : "第一次用？点“载入练习包”看例子，也可以从“添加条件”开始。";
    editor.replaceChildren(element("p", "", tip), guide, crumbs);
    if (!Array.isArray(list)) {
      editor.append(element("p", "", "当前规则不是条件组。取消可保留原方案。"));
      refresh();
      return;
    }
    const mode = group.all ? "all" : "any";
    editor.append(element("div", "rule-heading",
      input("组名", group.name, (name) => {
        group.name = name;
        crumbs.lastChild.textContent = title(path.at(-1));
        refresh();
      }),
      choice("组内条件", modes, mode, (next) => {
        delete group[mode];
        group[next] = list;
        render();
      }),
    ));
    if (diff) editor.append(element("p", "", "本组及其子组只判断同一张谱面。"));
    list.forEach((node, i) => {
      const nested = children(groupOf(node));
      const row = element("div", "rule-row");
      if (Array.isArray(nested)) {
        const prefix = node.someDifficulty ? "存在一张谱面 · " : "";
        const match = groupOf(node).all ? "全部满足" : "任一满足";
        row.append(button(`${prefix}${title(node)} · ${match} · ${nested.length} 项 ›`, () => {
          path.push(node);
          render();
        }, "text-button"));
      } else row.append(condition(node, fields));
      const actions = element("div", "rule-bar");
      function action(label, edit) {
        actions.append(button(label, () => {
          edit();
          render();
        }, "ghost"));
      }
      action("复制", () => list.splice(i + 1, 0, structuredClone(node)));
      if (i) action("上移", () => list.splice(i - 1, 0, ...list.splice(i, 1)));
      if (i + 1 < list.length) action("下移", () => list.splice(i + 1, 0, ...list.splice(i, 1)));
      action("删除", () => list.splice(i, 1));
      row.append(actions);
      editor.append(row);
    });
    function add(node) {
      list.push(node);
      if (children(groupOf(node))) path.push(node);
      render();
    }
    const tools = element("div", "rule-bar",
      button("添加条件", () => add(newCondition(fields[0]))),
      button("添加子组", () => add({ name: "子组", all: [] })),
    );
    if (!diff) tools.append(button("存在一张谱面", () => add({ someDifficulty: { all: [] } })));
    editor.append(tools);
    refresh();
  }

  dialog.append(
    element("div", "rule-bar", element("h2", "", "组合条件"), example),
    element("div", "rule-scroll", editor, preview),
    element("div", "rule-bar",
      button("恢复普通模式", () => finish(null), "ghost"),
      button("取消", () => finish(undefined), "secondary push-right"),
      save,
    ),
  );
  render();
  document.body.append(dialog);
  try {
    await new Promise((resolve) => {
      dialog.onclose = resolve;
      dialog.showModal();
    });
    return result;
  } finally {
    dialog.remove();
  }
}
