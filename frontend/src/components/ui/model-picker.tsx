"use client";

import * as React from "react";
import useSWR from "swr";

export type ModelList = { models: string[]; live: boolean; detail?: string; suggested?: string | null };

/** Ids that are clearly not text-generation models (speech, images, embeddings, moderation...). */
const NOT_FOR_AGENTS = /(embedding|tts|whisper|transcribe|image|audio|realtime|moderation|live|dall-e|sora|search-api|translate)/i;
const OTHER = "__other__";

/**
 * Choose a model for a provider: a real list of what the provider offers, with "Other" for typing an id that is
 * not listed. Falls back to a text box, and says why, when the provider cannot list its models.
 *
 * The list comes from a saved provider (`providerId`) or is handed in (`source`, for a provider not saved yet).
 * With `suggest`, an empty value is filled with the provider's suggested model so accepting it is one click;
 * the person still sees and confirms the choice.
 */
export function ModelPicker({ providerId, source, loading, value, onChange, emptyLabel, disabled, id, suggest }: {
  providerId?: string | null; source?: ModelList | null; loading?: boolean; value: string; onChange: (model: string) => void;
  /** What the empty choice means here, e.g. "Provider default (gpt-6-luna)". */
  emptyLabel: string; disabled?: boolean; id?: string; suggest?: boolean;
}) {
  const swr = useSWR<ModelList>(!source && providerId ? `/providers/${providerId}/models` : null);
  const data = source ?? swr.data;
  const busy = loading || (!source && swr.isLoading);
  const usable = React.useMemo(() => (data?.models ?? []).filter((m) => !NOT_FOR_AGENTS.test(m)), [data]);
  const [custom, setCustom] = React.useState(false);
  const suggested = data?.suggested && usable.includes(data.suggested) ? data.suggested : null;
  const offered = React.useRef<string | null>(null);
  React.useEffect(() => {
    // Offer the suggestion once per list, and only into an empty field: never over a choice already made.
    if (suggest && suggested && !value && offered.current !== suggested) { offered.current = suggested; onChange(suggested); }
  }, [suggest, suggested, value, onChange]);
  const listed = !value || usable.includes(value);
  const typing = custom || !listed;

  if (busy) return <select id={id} className="field" disabled><option>Asking the provider for its models…</option></select>;
  if (!source && !providerId) return <input id={id} className="field font-mono text-xs" value={value} disabled placeholder="Choose a provider first" readOnly />;
  if (swr.error || !usable.length) {
    return (
      <>
        <input id={id} className="field font-mono text-xs" value={value} disabled={disabled} placeholder="model id" onChange={(e) => onChange(e.target.value)} />
        <span className="mt-1 block text-xs text-amber">
          {data?.detail ? `No model list: ${data.detail}` : "The provider did not return a list of models."} You can type the model id.
        </span>
      </>
    );
  }
  return (
    <>
      <select id={id} className="field font-mono text-xs" disabled={disabled} value={typing ? OTHER : value}
        onChange={(e) => {
          if (e.target.value === OTHER) { setCustom(true); return; }
          setCustom(false);
          onChange(e.target.value);
        }}>
        <option value="">{emptyLabel}</option>
        {usable.map((m) => <option key={m} value={m}>{m}{m === suggested ? "  (suggested)" : ""}</option>)}
        <option value={OTHER}>Other model id…</option>
      </select>
      {typing && (
        <input className="field mt-1.5 font-mono text-xs" aria-label="Model id" autoFocus={custom} disabled={disabled} placeholder="Type a model id"
          value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </>
  );
}
