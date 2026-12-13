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
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";

export type FileTypeIconVariant = "stacked" | "inset";

export interface FileTypeIconProps {
  fileName: string;
  variant?: FileTypeIconVariant;
  size?: number | string;
  className?: string;
}

const imageColor = "text-purple-600 dark:text-purple-400";
const jpeg = { stacked: Jpg01Icon, inset: Jpg02Icon, color: imageColor };
const word = { stacked: Doc01Icon, inset: Doc02Icon, color: "text-blue-600 dark:text-blue-400" };
const excel = { stacked: Xls01Icon, inset: Xls02Icon, color: "text-green-700 dark:text-green-400" };
const powerpoint = {
  stacked: Ppt01Icon,
  inset: Ppt02Icon,
  color: "text-orange-700 dark:text-orange-400",
};
const plain = { stacked: FileEmpty02Icon, inset: FileEmpty02Icon, color: "text-muted-foreground" };

// Format labels belong to the artwork. WebP has no labeled pair in Hugeicons.
const formats = new Map([
  ["pdf", { stacked: Pdf01Icon, inset: Pdf02Icon, color: "text-red-600 dark:text-red-400" }],
  ["doc", word],
  ["docx", word],
  ["xls", excel],
  ["xlsx", excel],
  ["ppt", powerpoint],
  ["pptx", powerpoint],
  ["csv", { stacked: Csv01Icon, inset: Csv02Icon, color: "text-teal-700 dark:text-teal-400" }],
  ["txt", { stacked: Txt01Icon, inset: Txt02Icon, color: "text-muted-foreground" }],
  ["zip", { stacked: Zip01Icon, inset: Zip02Icon, color: "text-amber-700 dark:text-amber-400" }],
  ["jpg", jpeg],
  ["jpeg", jpeg],
  ["png", { stacked: Png01Icon, inset: Png02Icon, color: imageColor }],
  ["gif", { stacked: Gif01Icon, inset: Gif02Icon, color: imageColor }],
  ["webp", { stacked: FileImageIcon, inset: FileImageIcon, color: imageColor }],
]);

export function FileTypeIcon({
  fileName,
  variant = "inset",
  size = 24,
  className,
}: FileTypeIconProps) {
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  const format = formats.get(extension) ?? plain;
  return (
    <HugeiconsIcon
      aria-hidden="true"
      className={cn("shrink-0", format.color, className)}
      data-slot="file-type-icon"
      data-variant={variant}
      icon={format[variant]}
      size={size}
    />
  );
}
