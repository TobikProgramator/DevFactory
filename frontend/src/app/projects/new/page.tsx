"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import useSWR from "swr";

import { Button, ErrorNote, Field, Notice, PageHeader } from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import type { SystemStatus } from "@/lib/types";

const EXAMPLE = {
  name: "Personal Finance Dashboard",
  description: "A fully functional personal finance dashboard for tracking income and expenses, managing budgets and understanding monthly spending.",
  requirements: [
    "Transaction management: create, edit, delete and list transactions with date, amount, category and note",
    "Income and expense tracking with running balance",
    "Categories: create and manage categories; every transaction belongs to one",
    "Monthly analytics: totals per month, breakdown by category, income vs expenses",
    "Budget management: monthly budget per category with progress and overspend warning",
    "Charts for the monthly analytics and category breakdown",
    "PostgreSQL persistence",
    "Responsive frontend that works on phone and desktop",
    "REST API endpoints for every feature",
    "Automated tests for the API and the main UI flows",
  ].join("\n"),
  tech_stack: "Frontend: Next.js, React, TypeScript, Tailwind CSS, Recharts. Backend: Python, FastAPI, SQLAlchemy, Alembic. Database: PostgreSQL.",
};

export default function NewProjectPage() {
  const router = useRouter();
  const { data: system } = useSWR<SystemStatus>("/system/status");
  const [form, setForm] = React.useState({ name: "", description: "", requirements: "", tech_stack: "", design_references: "", constraints: "" });
  const [cfg, setCfg] = React.useState({ network_policy: "installs", postgres: true, max_concurrent_agents: 6, max_task_iterations: 3,
    max_repair_iterations: 3, budget_usd: "", budget_tokens: "", confirm_full_network: false });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ id: string }>("/projects", {
        ...form,
        config: {
          network_policy: cfg.network_policy, services: cfg.postgres ? ["postgres"] : [],
          max_concurrent_agents: cfg.max_concurrent_agents, max_task_iterations: cfg.max_task_iterations,
          max_repair_iterations: cfg.max_repair_iterations,
          budget_usd: cfg.budget_usd === "" ? null : Number(cfg.budget_usd),
          budget_tokens: cfg.budget_tokens === "" ? null : Number(cfg.budget_tokens),
          confirm_full_network: cfg.confirm_full_network,
        },
      });
      router.push(`/projects/${res.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-3xl">
      <PageHeader title="New project" description="Describe what to build. The Project Manager turns this into a requirements document; nothing runs until you start the workflow."
        actions={<>
          <Link href="/projects/import" className="inline-flex h-8 items-center rounded-md px-3 text-sm text-muted hover:bg-raised hover:text-ink">Start from a GitHub repository instead</Link>
          <Button type="button" onClick={() => setForm((f) => ({ ...f, ...EXAMPLE }))}>Fill with the finance dashboard example</Button>
        </>} />
      {system && !system.llm_ready && (
        <Notice tone="amber" className="mb-4">
          No model provider has an API key yet. You can create the project now, but agents cannot run until you add a key under Settings.
        </Notice>
      )}
      <div className="panel space-y-4 p-4">
        <Field label="Project name"><input className="field" required minLength={2} maxLength={120} value={form.name} onChange={set("name")} /></Field>
        <Field label="Description" hint="What the product is and who it is for.">
          <textarea className="field min-h-[72px]" required minLength={10} value={form.description} onChange={set("description")} />
        </Field>
        <Field label="Requirements" hint="One per line works well. Be as specific as you like.">
          <textarea className="field min-h-[180px]" value={form.requirements} onChange={set("requirements")} />
        </Field>
        <Field label="Preferred technology stack" hint="Optional. The Architect respects this."><textarea className="field min-h-[56px]" value={form.tech_stack} onChange={set("tech_stack")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Design references" hint="Optional."><textarea className="field min-h-[56px]" value={form.design_references} onChange={set("design_references")} /></Field>
          <Field label="Constraints" hint="Optional."><textarea className="field min-h-[56px]" value={form.constraints} onChange={set("constraints")} /></Field>
        </div>
      </div>

      <h2 className="mb-2 mt-6 text-base font-semibold">Execution and limits</h2>
      <div className="panel space-y-4 p-4">
        <Field label="Network access for generated code"
          hint={cfg.network_policy === "installs" ? "No network, except while a plain package-manager command (pip, npm…) is running. Private address ranges stay blocked."
            : cfg.network_policy === "off" ? "No network at all. Agents cannot install dependencies, so most projects will not build."
              : "Generated code can reach the public internet at any time. Private address ranges stay blocked."}>
          <select className="field" value={cfg.network_policy} onChange={(e) => setCfg((c) => ({ ...c, network_policy: e.target.value, confirm_full_network: false }))}>
            <option value="installs">Package installs only (recommended)</option>
            <option value="off">Off</option>
            <option value="full">Unrestricted outbound</option>
          </select>
        </Field>
        {cfg.network_policy === "full" && (
          <label className="flex items-start gap-2 text-sm text-amber">
            <input type="checkbox" className="mt-1" checked={cfg.confirm_full_network} onChange={(e) => setCfg((c) => ({ ...c, confirm_full_network: e.target.checked }))} />
            I understand that untrusted generated code will have outbound internet access for this project.
          </label>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={cfg.postgres} onChange={(e) => setCfg((c) => ({ ...c, postgres: e.target.checked }))} />
          Provide a PostgreSQL database to the sandbox (one empty database per branch)
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Agents working in parallel"><input className="field" type="number" min={1} max={8} value={cfg.max_concurrent_agents} onChange={(e) => setCfg((c) => ({ ...c, max_concurrent_agents: Number(e.target.value) }))} /></Field>
          <Field label="Attempts per task"><input className="field" type="number" min={1} max={10} value={cfg.max_task_iterations} onChange={(e) => setCfg((c) => ({ ...c, max_task_iterations: Number(e.target.value) }))} /></Field>
          <Field label="Self-repair rounds"><input className="field" type="number" min={0} max={10} value={cfg.max_repair_iterations} onChange={(e) => setCfg((c) => ({ ...c, max_repair_iterations: Number(e.target.value) }))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Budget in US dollars" hint="Optional. The workflow pauses when estimated spend reaches this. Only counts models with a known price.">
            <input className="field" type="number" min={0} step="0.01" placeholder="No limit" value={cfg.budget_usd} onChange={(e) => setCfg((c) => ({ ...c, budget_usd: e.target.value }))} />
          </Field>
          <Field label="Budget in tokens" hint="Optional. Always enforced, whatever the model.">
            <input className="field" type="number" min={0} step="1000" placeholder="No limit" value={cfg.budget_tokens} onChange={(e) => setCfg((c) => ({ ...c, budget_tokens: e.target.value }))} />
          </Field>
        </div>
      </div>
      {error && <div className="mt-4"><ErrorNote error={error} /></div>}
      <div className="mt-4 flex gap-2">
        <Button type="submit" variant="primary" busy={busy}>Create project</Button>
        <Button type="button" variant="ghost" onClick={() => router.push("/projects")}>Cancel</Button>
      </div>
    </form>
  );
}
