import { cn } from "@/lib/cn";
import type { Diff } from "@/lib/types";

const STATUS: Record<string, { label: string; cls: string }> = {
  A: { label: "added", cls: "text-mint" }, M: { label: "modified", cls: "text-amber" },
  D: { label: "deleted", cls: "text-rose" }, R: { label: "renamed", cls: "text-blue" },
};

export function FileStatus({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, cls: "text-muted" };
  return <span className={cn("w-16 shrink-0 text-xs font-semibold", s.cls)}>{s.label}</span>;
}

/** Unified diff with line colouring: a mint or rose gutter mark, a soft wash, and violet hunk headers. */
export function DiffView({ diff, className }: { diff: Diff; className?: string }) {
  if (!diff.files.length) return <p className="px-3 py-4 text-sm text-muted">No changes.</p>;
  const lines = diff.patch.split("\n");
  const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  return (
    <div className={className}>
      <div className="border-b border-line px-3 py-2">
        <p className="mb-1 flex items-center gap-3 font-mono text-2xs">
          <span className="text-muted">{diff.files.length} file{diff.files.length === 1 ? "" : "s"}</span>
          <span className="font-semibold text-mint">+{added}</span>
          <span className="font-semibold text-rose">−{removed}</span>
        </p>
        <ul>
          {diff.files.map((f) => (
            <li key={f.path} className="flex items-center gap-2 py-0.5 font-mono text-xs">
              <FileStatus status={f.status} />
              <span className="truncate text-ink/90">{f.path}</span>
            </li>
          ))}
        </ul>
      </div>
      {diff.patch ? (
        <pre className="overflow-x-auto bg-canvas/60 py-2 font-mono text-xs leading-[19px]">
          {lines.map((ln, i) => {
            const head = ln.startsWith("diff --git");
            const meta = head || ln.startsWith("index ") || ln.startsWith("+++") || ln.startsWith("---") || ln.startsWith("new file") || ln.startsWith("deleted file");
            const add = !meta && ln.startsWith("+");
            const del = !meta && ln.startsWith("-");
            return (
              <div key={i} className={cn("px-3",
                head && "mt-2 border-y border-line bg-raised/70 py-1 font-semibold text-ink first:mt-0",
                !head && meta && "text-faint",
                !meta && ln.startsWith("@@") && "my-0.5 bg-raised text-muted",
                add && "bg-mint/[0.06] text-ink shadow-[inset_2px_0_0_rgb(var(--mint))]",
                del && "bg-rose/[0.06] text-ink/75 shadow-[inset_2px_0_0_rgb(var(--rose))]",
                !meta && !/^[+\-@]/.test(ln) && "text-ink/70")}>
                {add || del ? <><span className={add ? "text-mint" : "text-rose"}>{ln[0]}</span>{ln.slice(1) || " "}</> : (ln || " ")}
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
