import { describe, expect, it } from "vitest";

import { extractNoticePlainText, sanitizeNoticeHtml } from "./html-sanitizer";

describe("Spec 04-04 — Notice HTML XSS sanitizer", () => {
  it("preserves safe rich-text headings, lists, formatting, code blocks, links, and clamped tables", () => {
    const input = [
      "<h2>系统维护通知</h2>",
      "<p>请各位<strong>注意</strong><em>今晚 23:00</em> 升级。</p>",
      '<ul><li>升级 <code>PostgreSQL 17</code></li><li><a href="https://example.com/changelog" target="_blank" rel="opener">查看变更日志</a></li></ul>',
      '<pre><code class="language-sql">SELECT 1;</code></pre>',
      '<table><thead><tr><th colspan="2">时间窗口</th><th rowspan="999">超大跨行</th></tr></thead><tbody><tr><td>开始</td><td>23:00</td></tr></tbody></table>',
    ].join("");

    const output = sanitizeNoticeHtml(input);
    expect(output).toContain("<h2>系统维护通知</h2>");
    expect(output).toContain("<strong>注意</strong>");
    expect(output).toContain("<em>今晚 23:00</em>");
    expect(output).toContain('href="https://example.com/changelog"');
    expect(output).toContain('rel="noopener noreferrer"');
    expect(output).not.toContain('rel="opener"');
    expect(output).toContain('target="_blank"');
    expect(output).toContain('<code class="language-sql">SELECT 1;</code>');
    expect(output).toContain('<th colspan="2">时间窗口</th>');
    expect(output).toContain('<th rowspan="20">超大跨行</th>');
  });

  it("strips script, iframe, inline event handlers, dangerous URL schemes, and dangling link attributes", () => {
    const xssPayload = [
      '<p onclick="alert(1)" style="position:fixed;inset:0">安全正文</p>',
      "<script>alert('xss')</script>",
      '<img src="x" onerror="fetch(\'https://evil.example/steal\')" />',
      '<svg onload="alert(2)"></svg>',
      '<iframe src="https://evil.example"></iframe>',
      '<a href="javascript:alert(3)" target="_top" onmouseover="alert(4)">恶意链接</a>',
      '<a href="java&#x09;script:alert(6)">混淆协议链接</a>',
      '<a href="data:text/html,<script>alert(5)</script>">数据链接</a>',
      '<a href="//evil.example/phish" target="_blank">协议相对链接</a>',
      '<code class="evil-class language-ts">const ok = true;</code>',
    ].join("");

    const sanitized = sanitizeNoticeHtml(xssPayload);
    expect(sanitized).toContain("<p>安全正文</p>");
    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/<iframe/i);
    expect(sanitized).not.toMatch(/<svg/i);
    expect(sanitized).not.toMatch(/<img/i);
    expect(sanitized).not.toMatch(/on\w+=/i);
    expect(sanitized).not.toMatch(/javascript:/i);
    expect(sanitized).not.toMatch(/data:/i);
    expect(sanitized).not.toContain("//evil.example");
    expect(sanitized).not.toContain("style=");
    expect(sanitized).not.toContain("evil-class");
    expect(sanitized).not.toContain('target="_top"');
    expect(sanitized).not.toContain('rel="noopener noreferrer"');
    expect(sanitized).toContain("<a>恶意链接</a>");
    expect(sanitized).toContain("<a>混淆协议链接</a>");
    expect(sanitized).toContain('<code class="language-ts">const ok = true;</code>');
  });

  it("extracts normalized plain text with block separation and decoded HTML entities", () => {
    expect(extractNoticePlainText("<p><br /></p><p>   </p>")).toBe("");
    expect(extractNoticePlainText("<h2>标题</h2><p>正文   内容</p>")).toBe("标题 正文 内容");
    expect(extractNoticePlainText("<p>R&amp;D &lt;v2.0&gt; &quot;OK&quot;</p>")).toBe(
      'R&D <v2.0> "OK"',
    );
  });
});
