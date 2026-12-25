const namedEntities = new Map([
  ["nbsp", "\u00a0"],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["mdash", "—"],
  ["ndash", "–"],
  ["hellip", "…"],
  ["times", "×"],
  ["divide", "÷"],
  ["plusmn", "±"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
]);

function decodeEntities(text: string) {
  // Decode complete references once so literal ampersands and escaped entity text survive OCR.
  return text.replace(/&([a-z]+|#\d+|#[xX][\da-fA-F]+);/g, (original, entity: string) => {
    if (!entity.startsWith("#")) return namedEntities.get(entity) ?? original;
    const hex = entity[1] === "x" || entity[1] === "X";
    const code = hex ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return original;
    return String.fromCodePoint(code);
  });
}

// OCR output is an HTML fragment. Only row and cell boundaries affect the
// table, so inline markup and unclosed void elements need no matching end tag.
export function tableRows(html: string) {
  const rows: string[][] = [];
  let row: string[] | undefined;
  let cell: string | undefined;
  function finishCell() {
    if (cell === undefined) return;
    // HTML permits an implied row around stray cells.
    if (!row) {
      row = [];
      rows.push(row);
    }
    row.push(decodeEntities(cell).replaceAll("\u00a0", " ").trim());
    cell = undefined;
  }

  let offset = 0;
  for (const tag of html.matchAll(/<(\/?)([a-z][\w:-]*)\b[^<>]*>/gi)) {
    if (cell !== undefined) cell += html.slice(offset, tag.index);
    offset = tag.index + tag[0].length;
    const name = tag[2]!.toLowerCase();
    if (name === "tr") {
      finishCell();
      row = undefined;
    } else if (name === "td" || name === "th") {
      finishCell();
      if (!tag[1]) cell = "";
    } else if (name === "br" && cell !== undefined) cell += "\n";
  }
  if (cell !== undefined) cell += html.slice(offset);
  finishCell();
  return rows;
}
