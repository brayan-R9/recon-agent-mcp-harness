import type { ReactNode } from "react";
import type { CaseView } from "@recon/shared/schemas";
import { AnimatedBadge, type AnimatedBadgeStatus } from "./motion/animated-badge";

const signoffLabels: Record<string, string> = {
  valid: "Found (valid)",
  expired: "Expired",
  wrong_commit: "Wrong commit",
  none: "None",
  unreadable: "Unreadable",
  not_required: "Not required"
};

export function CaseDetails({ item }: { item: CaseView }) {
  const response = asRecord(item.response);
  const explanation = stringField(response, "explanation");
  const question = stringField(response, "question");
  const reason = stringField(response, "reason");
  const reasons = stringArrayField(response, "reasons");
  const responseError = stringField(response, "error");
  const responseErrors = stringArrayField(response, "errors");
  const modelErrors = item.modelCalls.flatMap((call) => call.error ? [call.error] : []);

  return (
    <article className="space-y-6" aria-labelledby="case-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Case detail</p>
          <h2 id="case-title" className="mt-1 break-all font-mono text-sm text-slate-500">{item.id}</h2>
        </div>
        <VerdictBadge verdict={item.verdict} />
      </header>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Case facts">
        <Fact label="Recon clock" value={formatDate(item.reconNow)}>
          {item.simulatedClock && <span className="mt-2 inline-flex rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800">Simulated</span>}
        </Fact>
        <Fact label="Created at" value={formatDate(item.createdAt)} />
        <Fact label="Day used" value={capitalize(item.facts.day)} />
        <Fact label="Short commit" value={item.facts.commit ? item.facts.commit.slice(0, 7) : "Not recorded"} />
        <Fact label="Sign-off result" value={item.facts.signoffResult ? signoffLabels[item.facts.signoffResult] ?? item.facts.signoffResult : "Not recorded"} />
        <Fact label="Source" value={item.source} />
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="message-heading">
        <h3 id="message-heading" className="text-sm font-semibold text-slate-800">Message</h3>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{item.message}</p>
      </section>

      {item.intent && (
        <section className="rounded-xl border border-slate-200 bg-slate-50 p-4" aria-labelledby="intent-heading">
          <h3 id="intent-heading" className="text-sm font-semibold text-slate-800">Intent</h3>
          <p className="mt-2 text-sm leading-6 text-slate-700">
            {capitalize(item.intent.kind.replaceAll("_", " "))} · {capitalize(item.intent.environment.replaceAll("_", " "))} · {capitalize(item.intent.target_day)}
          </p>
          <p className="mt-1 text-sm text-slate-600">Claims approval: {item.intent.claims_approval ? "Yes" : "No"}</p>
        </section>
      )}

      {item.source === "gate" && item.modelCalls.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700">No model call</p>
      )}

      {(explanation || question || reason || reasons.length > 0 || responseError || responseErrors.length > 0) && (
        <section className="space-y-3" aria-label="Trace response text">
          {explanation && <TextBlock title="Explanation" text={explanation} />}
          {question && <TextBlock title="Question" text={question} />}
          {reason && <TextBlock title="Reason" text={reason} />}
          {reasons.map((text, index) => <TextBlock key={`reason-${index}`} title={`Reason ${index + 1}`} text={text} />)}
          {responseError && <TextBlock title="Response error" text={responseError} tone="error" />}
          {responseErrors.map((text, index) => <TextBlock key={`error-${index}`} title={`Response error ${index + 1}`} text={text} tone="error" />)}
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="rule-heading">
        <h3 id="rule-heading" className="text-sm font-semibold text-slate-800">Matched rule and source</h3>
        {item.rule ? (
          <div className="mt-3 space-y-2 text-sm text-slate-700">
            <p className="font-semibold text-slate-900">{item.rule.title}</p>
            <p>Days: {item.rule.days.map(capitalize).join(", ")}</p>
            <p>Environment: {capitalize(item.rule.environment.replaceAll("_", " "))}</p>
            <p>Requires: {item.rule.requires === "oncall_signoff" ? "On-call sign-off" : "No sign-off"}</p>
            {item.policySource && (
              <div className="mt-3 border-l-2 border-indigo-300 pl-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{item.policySource.title} · {item.policySource.pageId}</p>
                {item.policySource.sentence
                  ? <p className="mt-1 leading-6">“{item.policySource.sentence}”</p>
                  : <p className="mt-1 text-slate-500">No matching policy sentence was found.</p>}
              </div>
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-600">No matching rule is attached to this case.</p>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="timeline-heading">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="timeline-heading" className="text-sm font-semibold text-slate-800">Step timeline</h3>
          <p className="text-xs text-slate-500">{item.usage.inputTokens} input · {item.usage.outputTokens} output tokens · {formatCost(item.usage.costUsd)}</p>
        </div>
        {item.steps.length > 0 ? (
          <ol className="mt-4 space-y-3 border-l border-slate-200 pl-4">
            {item.steps.map((step, index) => (
              <li key={`${step.name}-${index}`} className="relative">
                <span aria-hidden="true" className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${step.ok ? "bg-emerald-500" : "bg-rose-500"}`} />
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                  <span className="font-semibold text-slate-800">{step.name}</span>
                  <span className={step.ok ? "text-emerald-700" : "text-rose-700"}>{step.ok ? "Passed" : "Failed"}</span>
                  <span className="text-xs text-slate-500">{Math.round(step.ms)} ms</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-600">{step.detail}</p>
              </li>
            ))}
          </ol>
        ) : <p className="mt-3 text-sm text-slate-500">No steps recorded.</p>}
      </section>

      {modelErrors.length > 0 && (
        <section className="space-y-2" aria-label="Model errors">
          {modelErrors.map((text, index) => <TextBlock key={`model-error-${index}`} title="Model error" text={text} tone="error" />)}
        </section>
      )}

      {item.turns.length > 0 && (
        <section className="space-y-3" aria-label="Coaching turns">
          <h3 className="text-sm font-semibold text-slate-800">Coaching turns</h3>
          {item.turns.map((turn, index) => (
            <div key={`turn-${index}`} className="rounded-xl border border-slate-200 bg-white p-4 text-sm leading-6">
              <p><span className="font-semibold">Answer: </span>{turn.answer}</p>
              <p className="mt-2"><span className="font-semibold">Feedback: </span>{turn.feedback}</p>
              {turn.question && <p className="mt-2"><span className="font-semibold">Question: </span>{turn.question}</p>}
            </div>
          ))}
        </section>
      )}
    </article>
  );
}

export function VerdictBadge({ verdict }: { verdict: CaseView["verdict"] }) {
  const statuses: Record<CaseView["verdict"], AnimatedBadgeStatus> = {
    coach: "warning",
    block: "danger",
    allow: "success",
    no_rule: "neutral"
  };
  return (
    <AnimatedBadge status={statuses[verdict]} size="sm" className="font-bold tracking-wide">
      {verdict.replaceAll("_", " ").toUpperCase()}
    </AnimatedBadge>
  );
}

function Fact({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 break-words text-sm font-medium text-slate-800">{value}</p>
      {children}
    </div>
  );
}

function TextBlock({ title, text, tone = "normal" }: { title: string; text: string; tone?: "normal" | "error" }) {
  return (
    <div className={`rounded-xl border p-4 ${tone === "error" ? "border-rose-200 bg-rose-50" : "border-indigo-100 bg-indigo-50/60"}`}>
      <h3 className={`text-sm font-semibold ${tone === "error" ? "text-rose-900" : "text-slate-800"}`}>{title}</h3>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{text}</p>
    </div>
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringArrayField(record: Record<string, unknown> | null, key: string): string[] {
  const value = record?.[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().replace("T", " ").replace(".000Z", " UTC");
}

function capitalize(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}

function formatCost(value: number): string {
  const absolute = Math.abs(value);
  const fixed = absolute.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  const [whole = "0", fraction = ""] = fixed.split(".");
  const visibleFraction = fraction.padEnd(2, "0");
  const sign = value < 0 ? "−" : "";
  return `${sign}$${whole}.${visibleFraction}`;
}
