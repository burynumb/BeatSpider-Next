// Shared by the editor, the guided exercise and the offline page.
const leaf = (field, op, value) => ({ field, op, value });

export function practice(animeLimit = 4) {
  const branch = (name, tag, op, nps) => ({
    name,
    all: [
      leaf("tags", "contains", tag),
      { someDifficulty: { all: [
        leaf("characteristic", "eq", "Standard"),
        leaf("nps", op, nps),
      ] } },
    ],
  });
  return {
    name: "练习包",
    all: [
      leaf("score", "gte", 80),
      { any: [branch("动漫入门", "anime", "lte", animeLimit), branch("技术挑战", "tech", "gte", 6)] },
    ],
  };
}

export function practiceMaps() {
  return ["a", "b", "c", "d"].map((id, i) => ({
    id,
    metadata: { songName: "测试曲 " + id.toUpperCase() + " 🎵", levelAuthorName: "示例谱师" },
    stats: { score: 0.8 },
    tags: [i < 2 ? "anime" : "tech"],
    versions: [{
      state: "Published", hash: id.repeat(40),
      diffs: [{characteristic: "Standard", difficulty: i % 2 ? "Expert" : "Normal", nps: i % 2 ? 7 : 3}],
    }],
  }));
}
