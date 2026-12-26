import { flattenTree, type Item, type Root } from "fumadocs-core/page-tree";

// 根目录用分隔符分组。子目录的首页存放在 index，需排在 children 之前。
export function docGroups(tree: Root) {
  const groups: { name: Root["name"]; pages: Item[] }[] = [];
  for (const node of tree.children) {
    if (node.type === "page") {
      groups.at(-1)?.pages.push(node);
      continue;
    }
    groups.push({ name: node.name, pages: node.type === "folder" ? flattenTree([node]) : [] });
  }
  return groups;
}
