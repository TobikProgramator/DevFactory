import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders agent-written Markdown. react-markdown does not render raw HTML, so documents cannot inject markup. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="prose-doc">
      <ReactMarkdown remarkPlugins={[remarkGfm]}
        components={{ a: ({ href, children: c }) => <a href={href} target="_blank" rel="noreferrer noopener">{c}</a> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
