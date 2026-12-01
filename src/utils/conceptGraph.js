/**
 * 概念图的分层（纯函数）：没有前置的在第 0 层，否则为前置的最大层数 + 1；同层保持计划顺序。
 * 前置里不在计划中的 id 忽略；遇到环（计划工具已拒绝，这里只防御）时按第 0 层处理。
 *
 * @param {{ id: string, requires: string[] }[]} concepts 按计划顺序
 * @returns {Object[][]} 每层的概念
 */
export function conceptLevels(concepts) {
  const list = Array.isArray(concepts) ? concepts : [];
  const byId = new Map(list.map((concept) => [concept.id, concept]));
  const levels = new Map();
  const visiting = new Set();
  const visit = (id) => {
    if (levels.has(id)) return levels.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const requires = (byId.get(id)?.requires ?? []).filter((ref) => byId.has(ref) && ref !== id);
    const level = requires.length ? Math.max(...requires.map(visit)) + 1 : 0;
    visiting.delete(id);
    levels.set(id, level);
    return level;
  };
  list.forEach((concept) => visit(concept.id));
  const rows = [];
  for (const concept of list) {
    const level = levels.get(concept.id);
    (rows[level] ??= []).push(concept);
  }
  return rows.filter(Boolean);
}
