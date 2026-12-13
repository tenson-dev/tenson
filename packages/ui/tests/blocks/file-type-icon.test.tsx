import {
  Csv01Icon,
  Csv02Icon,
  Doc01Icon,
  Doc02Icon,
  FileEmpty02Icon,
  FileImageIcon,
  Gif01Icon,
  Gif02Icon,
  Jpg01Icon,
  Jpg02Icon,
  Pdf01Icon,
  Pdf02Icon,
  Png01Icon,
  Png02Icon,
  Ppt01Icon,
  Ppt02Icon,
  Txt01Icon,
  Txt02Icon,
  Xls01Icon,
  Xls02Icon,
  Zip01Icon,
  Zip02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

function artwork(icon: IconSvgElement) {
  // Compare the actual drawing independently of the wrapper's size and color.
  const svg = renderToStaticMarkup(<HugeiconsIcon icon={icon} />);
  return svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"));
}

it.each([
  ["合同.PDF", Pdf01Icon, Pdf02Icon],
  ["报价.修订版.Xlsx", Xls01Icon, Xls02Icon],
  ["报价.xls", Xls01Icon, Xls02Icon],
  ["纪要.docx", Doc01Icon, Doc02Icon],
  ["纪要.doc", Doc01Icon, Doc02Icon],
  ["汇报.PPT", Ppt01Icon, Ppt02Icon],
  ["汇报.pptx", Ppt01Icon, Ppt02Icon],
  ["照片.jpg", Jpg01Icon, Jpg02Icon],
  ["照片.jpeg", Jpg01Icon, Jpg02Icon],
  ["截图.png", Png01Icon, Png02Icon],
  ["演示.gif", Gif01Icon, Gif02Icon],
  ["照片.webp", FileImageIcon, FileImageIcon],
  ["数据.csv", Csv01Icon, Csv02Icon],
  ["说明.txt", Txt01Icon, Txt02Icon],
  ["归档.pdf.zip", Zip01Icon, Zip02Icon],
] as const)("renders the stacked and inset artwork for %s", (fileName, stacked, inset) => {
  expect(renderToStaticMarkup(<FileTypeIcon fileName={fileName} variant="stacked" />)).toContain(
    artwork(stacked),
  );
  expect(renderToStaticMarkup(<FileTypeIcon fileName={fileName} variant="inset" />)).toContain(
    artwork(inset),
  );
});

it("defaults to an inset icon that does not repeat the adjacent file name", () => {
  const svg = renderToStaticMarkup(<FileTypeIcon fileName="合同.pdf" size={44} />);
  expect(svg).toContain(artwork(Pdf02Icon));
  expect(svg).toContain('aria-hidden="true"');
  expect(svg).toContain('width="44"');
  expect(svg).toContain('height="44"');
  expect(svg).not.toContain("合同.pdf");
});

it.each(["pdf", ".pdf", "合同.", "图纸.dwg"])("shows a plain document for %s", (fileName) => {
  expect(renderToStaticMarkup(<FileTypeIcon fileName={fileName} />)).toContain(
    artwork(FileEmpty02Icon),
  );
});
