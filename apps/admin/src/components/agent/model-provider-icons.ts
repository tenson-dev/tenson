import anthropic from "@/assets/model-providers/anthropic.png?no-inline";
import ark from "@/assets/model-providers/ark.svg?no-inline";
import bailian from "@/assets/model-providers/bailian.png?no-inline";
import cloudflare from "@/assets/model-providers/cloudflare.svg?no-inline";
import deepseek from "@/assets/model-providers/deepseek.svg?no-inline";
import gemini from "@/assets/model-providers/gemini.svg?no-inline";
import llmgatewayDark from "@/assets/model-providers/llmgateway-dark.svg?no-inline";
import llmgateway from "@/assets/model-providers/llmgateway.svg?no-inline";
import lovable from "@/assets/model-providers/lovable.svg?no-inline";
import moonshotDark from "@/assets/model-providers/moonshot-dark.png?no-inline";
import moonshot from "@/assets/model-providers/moonshot.png?no-inline";
import neonDark from "@/assets/model-providers/neon-dark.svg?no-inline";
import neon from "@/assets/model-providers/neon.svg?no-inline";
import ollamaDark from "@/assets/model-providers/ollama-dark.png?no-inline";
import ollama from "@/assets/model-providers/ollama.png?no-inline";
import openai from "@/assets/model-providers/openai.svg?no-inline";
import openrouterDark from "@/assets/model-providers/openrouter-dark.svg?no-inline";
import openrouter from "@/assets/model-providers/openrouter.svg?no-inline";
import siliconflow from "@/assets/model-providers/siliconflow.png?no-inline";
import vercelDark from "@/assets/model-providers/vercel-dark.svg?no-inline";
import vercel from "@/assets/model-providers/vercel.svg?no-inline";
import zhipu from "@/assets/model-providers/zhipu.png?no-inline";

// 原图和来源见 assets/model-providers/README.md。主题由管理端选择，可能与系统的配色偏好不同。
export const providerLogos = new Map<
  string,
  { kind: "direct" | "gateway"; src: string; darkSrc?: string }
>([
  ["bailian", { kind: "direct", src: bailian }],
  ["ark", { kind: "direct", src: ark }],
  ["zhipu", { kind: "direct", src: zhipu }],
  ["moonshot", { kind: "direct", src: moonshot, darkSrc: moonshotDark }],
  ["siliconflow", { kind: "gateway", src: siliconflow }],
  ["openai", { kind: "direct", src: openai }],
  ["anthropic", { kind: "direct", src: anthropic }],
  ["gemini", { kind: "direct", src: gemini }],
  ["deepseek", { kind: "direct", src: deepseek }],
  ["openrouter", { kind: "gateway", src: openrouter, darkSrc: openrouterDark }],
  ["vercel", { kind: "gateway", src: vercel, darkSrc: vercelDark }],
  ["cloudflare", { kind: "gateway", src: cloudflare }],
  ["lovable", { kind: "gateway", src: lovable }],
  ["llmgateway", { kind: "gateway", src: llmgateway, darkSrc: llmgatewayDark }],
  ["neon", { kind: "gateway", src: neon, darkSrc: neonDark }],
  ["ollama", { kind: "direct", src: ollama, darkSrc: ollamaDark }],
]);
