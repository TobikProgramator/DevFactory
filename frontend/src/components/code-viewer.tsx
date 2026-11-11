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
  monaco.editor.defineTheme("midnight", {
    base: "vs-dark", inherit: true,
    rules: [
      { token: "", foreground: "D8DAE4" },
      { token: "comment", foreground: "666B82", fontStyle: "italic" },
      { token: "keyword", foreground: "A99BE0" }, { token: "keyword.control", foreground: "A99BE0" },
      { token: "string", foreground: "8CC4A8" }, { token: "string.escape", foreground: "86C2CF" },
      { token: "number", foreground: "D4B06A" }, { token: "constant", foreground: "D4B06A" },
      { token: "type", foreground: "86C2CF" }, { token: "type.identifier", foreground: "86C2CF" },
      { token: "identifier.function", foreground: "93A9DA" }, { token: "function", foreground: "93A9DA" },
      { token: "tag", foreground: "D59A8C" }, { token: "attribute.name", foreground: "C99BBE" },
      { token: "attribute.value", foreground: "8CC4A8" }, { token: "delimiter", foreground: "8C90A6" },
      { token: "variable", foreground: "D8DAE4" }, { token: "regexp", foreground: "D0A27C" },
      { token: "key", foreground: "93A9DA" }, { token: "string.key.json", foreground: "93A9DA" },
      { token: "string.value.json", foreground: "8CC4A8" }, { token: "keyword.json", foreground: "D4B06A" },
      { token: "metatag", foreground: "D0A27C" }, { token: "annotation", foreground: "D0A27C" },
    ],
    colors: {
      "editor.background": "#0A0B10", "editor.foreground": "#D8DAE4", "editorLineNumber.foreground": "#3A3E52",
      "editorLineNumber.activeForeground": "#969AAE", "editor.lineHighlightBackground": "#101118",
      "editor.lineHighlightBorder": "#00000000", "editor.selectionBackground": "#9D8CE833",
      "editor.inactiveSelectionBackground": "#9D8CE81A", "editorGutter.background": "#0A0B10",
      "editorIndentGuide.background1": "#20222E", "editorIndentGuide.activeBackground1": "#303344",
      "editorCursor.foreground": "#9D8CE8", "editorBracketMatch.background": "#68C4D614", "editorBracketMatch.border": "#68C4D650",
      "scrollbarSlider.background": "#30334480", "scrollbarSlider.hoverBackground": "#303344C0",
      "editorWidget.background": "#101118", "editorWidget.border": "#303344",
    },
  });
}

/** Read-only code viewer (Monaco). Agents write the code; this is for inspection. */
export function CodeViewer({ path, content }: { path: string; content: string }) {
  return (
    <Editor
      height="100%" path={path} language={languageFor(path)} value={content} theme="midnight" beforeMount={defineTheme}
      options={{ readOnly: true, domReadOnly: true, minimap: { enabled: false }, fontSize: 12.5, lineHeight: 20, fontLigatures: true,
        fontFamily: "var(--font-mono), ui-monospace, monospace", scrollBeyondLastLine: false, renderLineHighlight: "line",
        wordWrap: "off", padding: { top: 8 }, automaticLayout: true, contextmenu: false, stickyScroll: { enabled: false } }}
    />
  );
}
