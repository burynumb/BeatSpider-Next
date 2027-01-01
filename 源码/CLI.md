# BeatSpider v4.3.0 离线批处理

在 `源码/` 目录使用 Node.js 22.12 或更高版本运行 `node scripts/cli.mjs --help`。命令读取本地文件，只向显式指定的输出目录写入结果。支持已具备元数据的离线筛选，封面识别和联网补全需要在桌面版另行处理。

v4.3.0 为预发行版，离线批处理和快照读取仍可能不稳定。先用小样本核对曲目、Hash 和顺序，再运行整批任务。小型 JSON 也可在独立网页 `BeatSpider.html` 打开筛选，使用方法见 [源码说明](README.md#离线筛选)。

## 筛选并检查清单

```powershell
node scripts/cli.mjs filter --snapshot cache.json --config practice.json --out result --name 练习清单
```

`--snapshot` 接受本地 JSON 数组、`docs`、`maps`、`data` 包装或完整的 `.bssnap` 快照。JSON 文件上限为 50 MiB。快照与其分块放在同一目录。命令行指定的文件决定本次输入。桌面方案请选择“数据缓存”来源，也可以省略 `source`。

`practice.json` 示例

```json
{
  "version": 5,
  "maxResults": 200,
  "rule": {
    "name": "低密度练习",
    "all": [
      { "field": "score", "op": "gte", "value": 80 },
      { "someDifficulty": { "all": [
        { "field": "characteristic", "op": "eq", "value": "Standard" },
        { "field": "nps", "op": "lte", "value": 4 }
      ] } }
    ]
  }
}
```

普通筛选可用 `{"version":4,"filters":{"ranges":{"score":[80,100]}}}`。需要映射外部字段时，加 `--mapping fields.json` 覆盖方案内的 `mapping`。例如 `{"id":"key","hash":"sha","score":"pct","scoreScale":"percent"}` 将外部的 `key`、`sha`、`pct` 映射为 ID、版本 Hash 和百分制评分。自定义映射需列出规则和导出所需的字段。

省略 `--out` 和 `--name` 只打印结果。指定两项后另存 `result/练习清单.json`。`songs` 按缓存首次出现顺序列出，含命中原因和谱面。`scope` 标明输入范围，`scanned` 为去重检查数，`matched` 为已知命中数，`shown` 为实际展示数。`warningCount` 合计读取失败、待确认及同 ID 版本冲突。`pending` 列出待确认 ID。`reason` 说明读取和截断状态。

`maxResults` 与桌面相同，默认 40，可设为 1 至 10000。`complete` 为假时先检查失败、冲突、待确认项或提高上限重新筛选。超过上限的输入可按条件拆成多份方案。

## 导出确认过的清单

```powershell
node scripts/cli.mjs export --list result/练习清单.json --out result --name 练习包
node scripts/cli.mjs export --list result/练习清单.json --out result --name 练习包 --format hashes
```

默认 `bplist` 生成歌单，`hashes` 生成每行一个大写 Hash 的文本。也可提供人工确认过的曲目数组，每项包含 `id`、40 位十六进制 `hash`，可选 `name`、`mapper`。空清单、未完成的结果、缺失 Hash 或版本冲突会阻止导出。重复项保留首次位置。每卷最多 10000 首、50 MiB，分卷使用 `.1`、`.2` 等编号。

## 批量生成

```powershell
node scripts/cli.mjs batch --snapshot library.bssnap --tasks tasks.json --out result
```

`tasks.json` 示例

```json
{
  "tasks": [
    { "config": "practice.json", "name": "练习包" },
    { "config": { "version": 4, "filters": { "ranked": "yes" } }, "name": "排位", "format": "hashes" }
  ]
}
```

任务按顺序共用一次读取的快照。`config` 和可选的 `mapping` 可写为对象或相对任务表目录的文件名。每项的 `name` 只填文件名主体。输出文件已存在时，该项报错并保留原文件。若分卷写入失败，仅撤回本项刚创建的文件。`results` 按原顺序列出筛选统计、输出文件或错误，单项失败后继续执行后续任务。

标准输出始终为一份 JSON，诊断写入标准错误。退出码 `0` 表示命令成功，`1` 表示有记录读取失败或批次中有失败任务，`2` 表示输入无效、无法启动或单次导出失败。筛选成功后仍需检查 `complete`。
