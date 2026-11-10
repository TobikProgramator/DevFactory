import { cn } from "@/lib/cn";
import type { Diff } from "@/lib/types";

const STATUS: Record<string, { label: string; cls: string }> = {
  A: { label: "added", cls: "text-teal" }, M: { label: "modified", cls: "text-amber" },
  D: { label: "deleted", cls: "text-coral" }, R: { label: "renamed", cls: "text-sky" },
};

export function FileStatus({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, cls: "text-muted" };
  return <span className={cn("w-16 shrink-0 text-xs", s.cls)}>{s.label}</span>;
}

/** Unified diff with line colouring. */
export function DiffView({ diff, className }: { diff: Diff; className?: string }) {
  if (!diff.files.length) return <p className="px-3 py-4 text-sm text-muted">No changes.</p>;
  const lines = diff.patch.split("\n");
  return (
    <div className={className}>
      <ul className="border-b border-line px-3 py-2">
        {diff.files.map((f) => (
          <li key={f.path} className="flex items-center gap-2 py-0.5 font-mono text-xs">
            <FileStatus status={f.status} />
            <span className="truncate text-ink/90">{f.path}</span>
          </li>
        ))}
      </ul>
      {diff.patch ? (
        <pre className="overflow-x-auto py-2 font-mono text-xs leading-[18px]">
          {lines.map((ln, i) => {
            const head = ln.startsWith("diff --git");
            const meta = head || ln.startsWith("index ") || ln.startsWith("+++") || ln.startsWith("---") || ln.startsWith("new file") || ln.startsWith("deleted file");
            return (
              <div key={i} className={cn("px-3",
                head && "mt-2 border-t border-line pt-2 font-medium text-ink",
                !head && meta && "text-faint",
                !meta && ln.startsWith("@@") && "bg-sky/10 text-sky",
                !meta && ln.startsWith("+") && "bg-teal/10 text-teal",
                !meta && ln.startsWith("-") && "bg-coral/10 text-coral",
                !meta && !/^[+\-@]/.test(ln) && "text-ink/80")}>
                {ln || " "}
              </div>
            );
          })}
        </pre>
      ) : (
        <p className="px-3 py-3 text-sm text-muted">Patch not available for this change.</p>
      )}
    </div>
  );
}
