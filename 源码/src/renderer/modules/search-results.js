// Guard unstructured IPC errors, progress and warnings as well as the
// engine's redacted failures before displaying or copying them.
export function searchMessage(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/(?:[a-z][\w+.-]{0,15}:\/\/|[a-z]:[\\/]|\\\\|(?<!\w)\/(?=\S))[^；。：]*/gi, "[地址已隐藏]")
    .replace(/(?:authorization|bearer|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|(?:auth|key|signature)\s*=|password|cookie|secret|令牌|密钥|密码)[^；。]*/gi, "[凭据已隐藏]")
    .trim();
}

export function searchRequest(config, previous, action) {
  if (!action) return config;
  if (!previous || previous.key !== JSON.stringify(config))
    throw new Error("来源或查找条件已改变，请重新查找。");
  if (action === "resume" && previous.continueLabel)
    return { ...config, resume: true };
  if (action === "retryFailed" && previous.canRetry)
    return { ...config, retryFailed: true };
  throw new Error("无法继续本次查找，请重新查找。");
}

export function searchView(config, result, selected) {
  const {
    songs, scanned, shown = songs.length, matched = shown, duplicates = 0,
    failed = 0, warnings = [], failures = [], cancelled, readComplete,
    canContinue, canRetry, truncated,
  } = result;
  const complete = readComplete && !failed && !cancelled;
  const random = config.source === "online" && config.sort === "Random";
  const remaining = matched - shown;
  const state = cancelled ? "已停止" : failed ? "有失败项" : complete ? "已读完" : "未读完";
  const title = state + (complete ? " · 命中 " : " · 已找到至少 ") + matched + " 首";
  const hint = [
    `已检查 ${scanned} 首（去重）`, `已展示 ${shown} 首`,
    `失败 ${failed} 项`, `重复 ${duplicates} 项`,
  ].join(" · ");
  const notices = [];
  if (result.snapshot)
    notices.push(`快照 · ${result.snapshot.exportedAt || "时间未注明"} · ${result.snapshot.complete ? "已核对声明范围" : "仅覆盖部分来源"}`);
  if (result.unknown)
    notices.push(`待确认 ${result.unknown} 首（缺少必要信息） · ${result.pending?.join("、") || ""}`);
  const missing = Object.entries(result.missing || {}).filter(([, n]) => n > 0);
  if (missing.length) notices.push("全量缺失 · " + missing.map(([k, n]) => k + " " + n).join("，"));
  if (!complete || truncated || remaining > 0) {
    if (result.reason) notices.push(searchMessage(result.reason));
    if (random) notices.push("随机排序无法稳定续查，请重新查找。");
    else if (canContinue && !readComplete)
      notices.push("若来源已变化，请重新查找。");
    else if (!canContinue && !canRetry)
      notices.push("请检查来源和条件后重新查找。");
  }
  if (failed) {
    notices.push(canRetry ? "可单独重试可恢复项。" : "请查看失败项并核对来源。");
  } else if (warnings.length) {
    notices.push(...warnings.slice(0, 3).map(searchMessage));
  } else if (complete && !matched) {
    notices.push("试试降低筛选要求或清空关键词。");
  }
  const details = failures.length ? failures : warnings;
  const report = failed ? [
    `共失败 ${failed} 项，列出 ${details.length} 项`,
    ...details.map((line, i) => `${i + 1}. ${searchMessage(line)}`),
  ].join("\n") : "";
  const ids = new Set(songs.map(({ id }) => id));
  let continueLabel = "";
  if (canContinue && !random) {
    if (remaining > config.maxResults)
      continueLabel = `再显示 ${config.maxResults} 首（剩余 ${remaining} 首）`;
    else if (remaining > 0) continueLabel = `显示剩余 ${remaining} 首`;
    else continueLabel = "继续查找";
  }
  return {
    key: JSON.stringify(config),
    complete: complete && !truncated && !remaining && !result.unknown && !missing.length && result.snapshot?.complete !== false,
    title, hint, notice: notices.join("\n"), report, canRetry,
    continueLabel,
    // Both actions return a cumulative list in source order.
    songs,
    selected: new Set([...selected].filter((id) => ids.has(id))),
  };
}
