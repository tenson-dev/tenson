import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { ShieldCheck } from "lucide-react";

import { appName, docsRoute } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="group inline-flex items-center gap-2.5 font-semibold tracking-tight">
          <span className="inline-flex size-6.5 items-center justify-center rounded-md border border-[#369DAD]/40 bg-[#193B59] text-[#EFF2F4] shadow-xs transition-all duration-200 group-hover:border-[#369DAD] group-hover:bg-[#19232D]">
            <ShieldCheck className="size-3.5 text-[#369DAD]" aria-hidden="true" />
          </span>
          <span className="text-[15px]">{appName}</span>
        </span>
      ),
    },
  };
}

export function homeOptions(): BaseLayoutProps {
  return {
    ...baseOptions(),
    links: [
      {
        text: "文档",
        url: docsRoute,
        active: "url",
      },
      {
        text: "快速开始",
        url: `${docsRoute}/getting-started`,
      },
      {
        text: "架构决策",
        url: `${docsRoute}/architecture`,
      },
      {
        text: "部署指南",
        url: `${docsRoute}/deployment`,
      },
    ],
  };
}
