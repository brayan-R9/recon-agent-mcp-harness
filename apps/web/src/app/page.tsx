"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CaseView } from "@recon/shared/schemas";
import { CaseDetails, VerdictBadge } from "../components/case-details";
import { Loader } from "../components/motion/loader";
import { fetchCases, fetchHealth } from "../lib/recon-api";
import { useDashboardState, type VerdictFilter } from "../lib/dashboard-state";

const filters: { value: VerdictFilter; label: string }[] = [
  { value: "all", label: "All verdicts" },
  { value: "coach", label: "Coach" },
  { value: "block", label: "Block" },
  { value: "allow", label: "Allow" },
  { value: "no_rule", label: "No rule" }
];

export default function HomePage() {
  const [mounted, setMounted] = useState(false);
  const casesQuery = useQuery({
    queryKey: ["recon", "cases"],
    queryFn: fetchCases,
    enabled: mounted,
    refetchInterval: 2_000
  });
  const healthQuery = useQuery({
    queryKey: ["recon", "health"],
    queryFn: fetchHealth,
    enabled: mounted,
    refetchInterval: 2_000
  });
  const selectedCaseId = useDashboardState((state) => state.selectedCaseId);
  const verdictFilter = useDashboardState((state) => state.verdictFilter);
  const selectCase = useDashboardState((state) => state.selectCase);
  const setVerdictFilter = useDashboardState((state) => state.setVerdictFilter);

  useEffect(() => setMounted(true), []);
  const cases = casesQuery.data ?? [];
  const filteredCases = verdictFilter === "all"
    ? cases
    : cases.filter((item) => item.verdict === verdictFilter);
  const selectedCase = filteredCases.find((item) => item.id === selectedCaseId) ?? null;

  useEffect(() => {
    if (filteredCases.length === 0) {
      if (selectedCaseId !== null) selectCase(null);
      return;
    }
    if (!filteredCases.some((item) => item.id === selectedCaseId)) {
      selectCase(filteredCases[0]?.id ?? null);
    }
  }, [filteredCases, selectedCaseId, selectCase]);

  const unavailable = casesQuery.isError || healthQuery.isError;
  const loading = casesQuery.isPending || healthQuery.isPending;
  const coreError = casesQuery.error ?? healthQuery.error;
  const retry = () => {
    void casesQuery.refetch();
    void healthQuery.refetch();
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-indigo-700 text-lg font-black text-white">R</div>
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight text-slate-950">Recon</h1>
              <p className="text-xs text-slate-500">Read-only case review</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" aria-label="Core status">
            {healthQuery.data ? (
              <>
                <HeaderTag label={`Model · ${healthQuery.data.model}`} />
                <HeaderTag label={healthQuery.data.mock ? "Mock mode" : "Live model"} />
                <HeaderTag label={healthQuery.data.simulatedClock ? "Simulated clock" : "Live clock"} tone={healthQuery.data.simulatedClock ? "violet" : "slate"} />
              </>
            ) : unavailable ? (
              <HeaderTag label="Core unreachable" tone="rose" />
            ) : <HeaderTag label="Checking core…" />}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-indigo-700">RECON</p>
            <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">Decision cases</h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">Review the request, policy rule, and trace behind each decision.</p>
          </div>
          <p className="text-xs text-slate-500">Refreshes every 2 seconds</p>
        </div>

        {unavailable ? (
          <section className="rounded-2xl border border-rose-200 bg-white p-6 shadow-sm" role="alert" aria-live="assertive">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-rose-900">Core unreachable</h3>
                <p className="mt-1 max-w-xl text-sm leading-6 text-slate-700">
                  Recon could not read a valid response from the core service. {coreError instanceof Error ? coreError.message : "Check that it is running, then retry."}
                </p>
              </div>
              <button onClick={retry} className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700">
                Retry
              </button>
            </div>
          </section>
        ) : loading ? (
          <section className="grid min-h-64 place-items-center rounded-2xl border border-slate-200 bg-white p-8 shadow-sm" role="status" aria-live="polite">
            <div className="flex items-center gap-3 text-sm font-medium text-slate-700">
              <Loader variant="spinner" size={16} label="Loading Recon cases" className="text-indigo-600" />
              Loading Recon cases…
            </div>
          </section>
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-[350px_minmax(0,1fr)]">
            <aside className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="Case list">
              <div className="border-b border-slate-200 p-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-semibold text-slate-900">Cases <span className="ml-1 text-sm font-normal text-slate-500">({filteredCases.length})</span></h3>
                  <label className="sr-only" htmlFor="verdict-filter">Filter cases by verdict</label>
                  <select
                    id="verdict-filter"
                    value={verdictFilter}
                    onChange={(event) => setVerdictFilter(event.currentTarget.value as VerdictFilter)}
                    className="max-w-36 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    {filters.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
                  </select>
                </div>
              </div>
              {cases.length === 0 ? (
                <p className="p-6 text-sm text-slate-600" role="status" aria-live="polite">No cases yet. A new case will appear here.</p>
              ) : filteredCases.length === 0 ? (
                <p className="p-6 text-sm text-slate-600" role="status" aria-live="polite">No cases match this verdict filter.</p>
              ) : (
                <ul className="max-h-[calc(100vh-260px)] overflow-y-auto p-2">
                  {filteredCases.map((item) => (
                    <li key={item.id}>
                      <CaseButton item={item} selected={selectedCaseId === item.id} onSelect={() => selectCase(item.id)} />
                    </li>
                  ))}
                </ul>
              )}
            </aside>

            <section className="min-h-80 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" aria-label="Selected case details">
              {selectedCase ? <CaseDetails item={selectedCase} /> : (
                <p className="grid min-h-64 place-items-center text-center text-sm text-slate-500" role="status" aria-live="polite">
                  {cases.length === 0 ? "No case selected." : "Choose a case to see its details."}
                </p>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

function CaseButton({ item, selected, onSelect }: { item: CaseView; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 ${selected ? "border-indigo-300 bg-indigo-50" : "border-transparent hover:border-slate-200 hover:bg-slate-50"}`}
    >
      <div className="flex items-center justify-between gap-2">
        <VerdictBadge verdict={item.verdict} />
        <time className="shrink-0 text-xs text-slate-500" dateTime={item.createdAt}>{shortDate(item.createdAt)}</time>
      </div>
      <p className="mt-2 line-clamp-2 break-words text-sm font-medium leading-5 text-slate-800">{item.message}</p>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span className="truncate">{item.source}</span>
        <span className="shrink-0">{item.facts.day}</span>
      </div>
    </button>
  );
}

function HeaderTag({ label, tone = "slate" }: { label: string; tone?: "slate" | "violet" | "rose" }) {
  const colors = {
    slate: "border-slate-200 bg-slate-50 text-slate-700",
    violet: "border-violet-200 bg-violet-50 text-violet-800",
    rose: "border-rose-200 bg-rose-50 text-rose-800"
  };
  return <span className={`max-w-full rounded-full border px-3 py-1.5 text-xs font-semibold ${colors[tone]}`}>{label}</span>;
}

function shortDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 16).replace("T", " ");
}
