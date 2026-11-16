"use client";

import type { Monaco } from "@monaco-editor/react";
import dynamic from "next/dynamic";

import { useResolvedTheme } from "@/lib/prefs";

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
  monaco.editor.defineTheme("daylight", {
    base: "vs", inherit: true,
    rules: [
      { token: "", foreground: "181A24" }, { token: "comment", foreground: "6E7388", fontStyle: "italic" },
      { token: "keyword", foreground: "5A44C4" }, { token: "string", foreground: "1A7A56" }, { token: "number", foreground: "8A5E00" },
      { token: "type", foreground: "06728A" }, { token: "function", foreground: "2F5BC0" }, { token: "tag", foreground: "B04A30" },
      { token: "attribute.name", foreground: "9C3A7C" }, { token: "delimiter", foreground: "54596E" },
    ],
    colors: {
      "editor.background": "#FFFFFF", "editor.foreground": "#181A24", "editorLineNumber.foreground": "#A4A8B8",
      "editorLineNumber.activeForeground": "#54596E", "editor.lineHighlightBackground": "#F5F6FA",
      "editor.lineHighlightBorder": "#00000000", "editor.selectionBackground": "#6852D433", "editorGutter.background": "#FFFFFF",
      "editorIndentGuide.background1": "#E6E8EF", "editorCursor.foreground": "#6852D4",
    },
  });
}

/** Read-only code viewer (Monaco). Agents write the code; this is for inspection. */
export function CodeViewer({ path, content }: { path: string; content: string }) {
  const theme = useResolvedTheme();
  return (
    <Editor
      height="100%" path={path} language={languageFor(path)} value={content} theme={theme === "light" ? "daylight" : "midnight"} beforeMount={defineTheme}
      options={{ readOnly: true, domReadOnly: true, minimap: { enabled: false }, fontSize: 12.5, lineHeight: 20, fontLigatures: true,
        fontFamily: "var(--font-mono), ui-monospace, monospace", scrollBeyondLastLine: false, renderLineHighlight: "line",
        wordWrap: "off", padding: { top: 8 }, automaticLayout: true, contextmenu: false, stickyScroll: { enabled: false } }}
    />
  );
}
