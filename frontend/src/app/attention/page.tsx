"use client";

import { AttentionList } from "@/components/attention";

export default function AttentionPage() {
  return (
    <div className="max-w-4xl space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-[-0.02em]">Needs you</h1>
        <p className="mt-1 text-sm text-muted">Questions from the agents, work waiting for your approval, and anything that failed, across every project, with what has already been tried and what you can do.</p>
      </div>
      <AttentionList />
    </div>
  );
}
