import { onTestFinished } from "vitest";

export function captureDownloads() {
  const links: HTMLAnchorElement[] = [];
  function capture(event: MouseEvent) {
    if (event.target instanceof HTMLAnchorElement && event.target.hasAttribute("download")) {
      event.preventDefault();
      links.push(event.target);
    }
  }
  document.addEventListener("click", capture);
  onTestFinished(() => document.removeEventListener("click", capture));
  return links;
}
