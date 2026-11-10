"use client";

import type { Monaco } from "@monaco-editor/react";
import dynamic from "next/dynamic";

import { Loading } from "./ui/primitives";

const Editor = dynamic(() => import("@monaco-editor/react").then((m) => m.default), {
  ssr: false, loading: () => <Loading label="Loading editor" />,
});

const LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", json: "json", md: "markdown", css: "css", scss: "scss", html: "html", yml: "yaml", yaml: "yaml",
  sql: "sql", sh: "shell", toml: "ini", ini: "ini", cfg: "ini", xml: "xml", go: "go", rs: "rust", java: "java",
  dockerfile: "dockerfile", mako: "python", txt: "plaintext", env: "ini",
};

export function languageFor(path: string): string {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  if (name.startsWith(".env")) return "ini";
  return LANG[name.split(".").pop() ?? ""] ?? "plaintext";
}

function defineTheme(monaco: Monaco) {
  monaco.editor.defineTheme("graphite", {
    base: "vs-dark", inherit: true,
    rules: [
      { token: "comment", foreground: "5B6573" }, { token: "keyword", foreground: "9C8CF0" },
      { token: "string", foreground: "4CB58A" }, { token: "number", foreground: "E8A23D" },
      { token: "type", foreground: "60A5DE" },
    ],
    colors: {
      "editor.background": "#0E1116", "editor.foreground": "#E6EAF0", "editorLineNumber.foreground": "#5B6573",
      "editorLineNumber.activeForeground": "#8A94A3", "editor.lineHighlightBackground": "#151A21",
      "editor.selectionBackground": "#36404E", "editorGutter.background": "#0E1116",
      "scrollbarSlider.background": "#36404E80", "editorWidget.background": "#151A21",
    },
  });
}

/** Read-only code viewer (Monaco). Agents write the code; this is for inspection. */
export function CodeViewer({ path, content }: { path: string; content: string }) {
  return (
    <Editor
      height="100%" path={path} language={languageFor(path)} value={content} theme="graphite" beforeMount={defineTheme}
      options={{ readOnly: true, domReadOnly: true, minimap: { enabled: false }, fontSize: 12.5, lineHeight: 19,
        fontFamily: "var(--font-mono), ui-monospace, monospace", scrollBeyondLastLine: false, renderLineHighlight: "line",
        wordWrap: "off", padding: { top: 8 }, automaticLayout: true, contextmenu: false, stickyScroll: { enabled: false } }}
    />
  );
}
