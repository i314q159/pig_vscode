import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { marked } from "marked";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlight(text: string, language: string | undefined): string {
  const lang = (language || "").trim().toLowerCase();
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* fall through */
    }
  }
  if (text.length < 12_000) {
    try {
      return hljs.highlightAuto(text).value;
    } catch {
      /* fall through */
    }
  }
  return escapeHtml(text);
}

const renderer = new marked.Renderer();
renderer.code = ({ text, lang }: any) => {
  const language = lang ? String(lang).split(/\s+/)[0] : "";
  const body = highlight(text, language);
  return `<div class="code-block"><div class="code-head"><span class="code-lang">${
    language ? escapeHtml(language) : "text"
  }</span><button class="copy-code" type="button">Copy</button></div><pre><code class="hljs">${body}</code></pre></div>`;
};

marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(text: string): string {
  if (!text) return "";
  let html: string;
  try {
    html = marked.parse(text, { renderer }) as string;
  } catch {
    html = `<p>${escapeHtml(text)}</p>`;
  }
  const clean = DOMPurify.sanitize(html, {
    ADD_ATTR: ["target", "rel"],
    FORBID_TAGS: ["style", "form", "input", "textarea", "select", "iframe", "object", "embed"],
  });
  const template = document.createElement("template");
  template.innerHTML = clean;
  template.content.querySelectorAll("a").forEach((anchor) => {
    const href = anchor.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noreferrer");
    }
  });
  return template.innerHTML;
}

export function escapeText(text: string): string {
  return escapeHtml(text);
}
