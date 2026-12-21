"use client";
import { useEffect, useState } from "react";
import { fetchJSON } from "../lib/http";
import { ClientCache } from "../lib/client-cache";
import { indiaToday, stages, leadStages, type CRMRecord, type Action } from "../lib/model";
import { duration } from "../lib/stage-timing";
import FollowUpPanel from "./follow-up-panel";
export type DashboardData = { counts: { module: string; stage: string; count: number }[]; pipelineValue: string; outstandingValue: string; outstandingCount: number; followupCounts: { label: string; count: number }[]; recentIds: string[]; followupIds: string[]; records: CRMRecord[]; relatedRecords: CRMRecord[]; funnel: { label: string; count: number; percent: number }[]; timing: { rows: { path: string; current: number | null; previous: number | null; count: number; previousCount: number }[] } };
type Props = { userId: string; version: number; can: (module: string, action: Action) => boolean; loaded: (data: DashboardData) => void; open: (record: CRMRecord) => void; owner: (id: string) => string; company: (id: string | null) => string; navigate: (module: string, filter?: string) => void; complete: (record: CRMRecord) => void };
const cache = new ClientCache<DashboardData>(4, 2 * 1024 * 1024, 30_000);
const empty: DashboardData = { counts: [], pipelineValue: "", outstandingValue: "", outstandingCount: 0, followupCounts: [], recentIds: [], followupIds: [], records: [], relatedRecords: [], funnel: [], timing: { rows: [] } };
export default function OverviewDashboard(p: Props) {
  const today = indiaToday(), month = today.slice(0, 7) + "-01", key = p.userId + ":" + p.version;
  const [from, setFrom] = useState(month), [to, setTo] = useState(today);
  const [data, setData] = useState<DashboardData | null>(() => cache.get(key)?.value || null);
  const [busy, setBusy] = useState(!data), [detailsBusy, setDetailsBusy] = useState(!data), [error, setError] = useState(""), [detailsError, setDetailsError] = useState("");
  const [retry, setRetry] = useState(0), [report, setReport] = useState<{ from: string; to: string } | null>(null);
  const [reportBusy, setReportBusy] = useState(false), [reportError, setReportError] = useState("");
  const [analysis, setAnalysis] = useState<Pick<DashboardData, "funnel" | "timing"> | null>(null);
  useEffect(() => {
    const abort = new AbortController(), cached = cache.get(key);
    if (cached) { setData(cached.value); p.loaded(cached.value); if (cached.fresh && !retry) { setBusy(false); setDetailsBusy(false); return; } }
    setBusy(!cached); setDetailsBusy(true); setError(""); setDetailsError("");
    const request = async (section: string) => {
      const { response, body } = await fetchJSON<Partial<DashboardData> & { error?: string }>("/api/crm?mode=dashboard&section=" + section, { signal: abort.signal });
      if (!response.ok) throw new Error(body.error || "Unable to load this dashboard section."); return body;
    };
    void (async () => {
      try {
        const summary = { ...empty, ...await request("summary") };
        if (abort.signal.aborted) return;
        setData(summary); setBusy(false); p.loaded(summary);
        try {
          const complete = { ...summary, ...await request("details") };
          if (!abort.signal.aborted) { setData(complete); cache.set(key, complete); p.loaded(complete); }
        } catch (reason) { if (!abort.signal.aborted) setDetailsError(reason instanceof Error ? reason.message : "Unable to load follow-ups."); }
      } catch (reason) { if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load totals."); }
      finally { if (!abort.signal.aborted) { setBusy(false); setDetailsBusy(false); } }
    })();
    return () => abort.abort();
  }, [key, retry]);
  useEffect(() => {
    if (!report) return;
    const abort = new AbortController(); setReportBusy(true); setReportError(""); setAnalysis(null);
    void Promise.all(["conversion", "timing"].map(async section => {
      const { response, body } = await fetchJSON<Partial<DashboardData> & { error?: string }>("/api/crm?" + new URLSearchParams({ mode: "dashboard", section, ...report }), { signal: abort.signal });
      if (!response.ok) throw new Error(body.error || "Unable to load analysis."); return body;
    })).then(parts => { if (!abort.signal.aborted) setAnalysis({ funnel: parts[0].funnel || [], timing: parts[1].timing || { rows: [] } }); })
      .catch(reason => { if (!abort.signal.aborted) setReportError(reason.message); }).finally(() => { if (!abort.signal.aborted) setReportBusy(false); });
    return () => abort.abort();
  }, [report, p.version]);
  if (!data) return error ? <div role="alert" className="error-banner">{error}<button onClick={() => setRetry(value => value + 1)}>Retry</button></div> : <div className="record-loading" role="status"><span className="spinner" />Loading dashboard totals…</div>;
  const count = (module: string, stage?: string) => data.counts.filter(row => row.module === module && (!stage || row.stage === stage)).reduce((sum, row) => sum + row.count, 0);
  const active = count("opportunities") - count("opportunities", "Accepted") - count("opportunities", "Closed lost");
  const followCount = (label: string) => data.followupCounts.filter(row => label === "All" || row.label === label).reduce((sum, row) => sum + row.count, 0);
  const records = new Map(data.records.map(record => [record.id, record]));
  return <div aria-busy={busy}>
    {error && <p className="error-banner" role="alert">{error}<button onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
    <div className="stats-grid">{[{ label: "Active opportunities", value: String(active), module: "opportunities" }, { label: "Pipeline value", value: data.pipelineValue, module: "opportunities" }, { label: "Follow-ups overdue", value: detailsBusy ? "Loading…" : detailsError ? "Unavailable" : String(followCount("Overdue")), module: "followups" }, { label: "Outstanding invoices", value: data.outstandingValue, module: "invoices" }].map(tile => <button className="stat-card" key={tile.label} onClick={() => p.navigate(tile.module, tile.module === "followups" ? "Overdue" : undefined)}><span>{tile.label}</span><h2>{tile.value}</h2></button>)}</div>
    <div className="dashboard-grid"><section className="card pipeline-card"><div className="card-heading"><h2>Sales pipeline</h2><button className="text-button" onClick={() => p.navigate("opportunities")}>View pipeline</button></div><div className="pipeline-summary"><strong>{data.pipelineValue}</strong><span>potential revenue</span><span className="badge">{active} active deals</span></div><div className="pipeline-bars" style={{ gridTemplateColumns: `repeat(${stages.length},1fr)` }}>{stages.map((stage, index) => <button className="pipeline-stage" key={stage} onClick={() => p.navigate("opportunities", stage)}><div className="bar-track"><div className={"bar bar-" + index} style={{ height: Math.max(5, count("opportunities", stage) / Math.max(1, count("opportunities")) * 100) + "%" }} /></div><strong>{count("opportunities", stage)}</strong><span>{stage}</span></button>)}</div></section><section className="card lead-overview"><div className="card-heading"><h2>Lead outreach</h2></div><div className="lead-status-grid">{leadStages.map(stage => <button key={stage} onClick={() => p.navigate("enquiries", stage)}><span>{stage}</span><strong>{count("enquiries", stage)}</strong></button>)}</div></section></div>
    {detailsError ? <div className="error-banner" role="alert">{detailsError}<button onClick={() => setRetry(value => value + 1)}>Retry follow-ups</button></div> : <FollowUpPanel records={data.followupIds.map(id => records.get(id)!).filter(Boolean)} today={today} owner={p.owner} company={p.company} open={p.open} can={p.can} complete={p.complete} viewAll={() => p.navigate("followups")} server={{ page: 0, total: followCount("All"), counts: data.followupCounts, filter: "All", changePage: () => p.navigate("followups"), changeFilter: filter => p.navigate("followups", filter), busy: detailsBusy }} />}
    <section className="card"><div className="card-heading"><h2>Recently updated</h2><span className="badge">{data.counts.reduce((sum, row) => sum + row.count, 0).toLocaleString("en-IN")} records</span></div>{detailsBusy ? <p className="analytics-caption" role="status">Loading recent records…</p> : <div className="recent-grid">{data.recentIds.map(id => records.get(id)).filter((record): record is CRMRecord => !!record).map(record => <button className="recent-item" key={record.id} onClick={() => p.open(record)}><strong>{record.title}</strong><small>{record.module}</small></button>)}</div>}</section>
    {p.can("enquiries", "view") && <section className="card conversion-card"><div className="card-heading"><div><h2>Lead conversion matrix</h2><p>Leads created in the selected period · progress to date</p></div><div className="conversion-dates"><button className="text-button" onClick={() => { setFrom(month); setTo(today); }}>This month</button><label>From<input type="date" value={from} aria-label="Lead conversion from date" onChange={event => setFrom(event.target.value)} /></label><label>To<input type="date" value={to} aria-label="Lead conversion to date" onChange={event => setTo(event.target.value)} /></label><button className="primary" disabled={reportBusy || !from || !to || from > to} onClick={() => setReport({ from, to })}>{reportBusy ? "Loading…" : report ? "Apply" : "Load analysis"}</button></div></div>
      {reportError && <p className="error-banner" role="alert">{reportError}<button onClick={() => setReport(report ? { ...report } : null)}>Retry</button></p>}
      {!report && <p className="conversion-caption">Choose a period and load conversion and stage timing analysis. You can continue using the dashboard while reports load.</p>}
      {analysis && <><div className="conversion-funnel">{analysis.funnel.map((step, index) => <div className={"conversion-step conversion-step-" + index} key={step.label}><span>{step.label}</span><strong>{step.count.toLocaleString("en-IN")}</strong><small>{step.percent}%</small></div>)}</div><p className="conversion-caption">Percentages of leads created in the applied period. Linked opportunities count each lead once. Unlinked imported deals are excluded.</p><div className="stage-timing"><h3>Average time between stages</h3><p className="subtle">Transitions completed in the applied period, compared with the previous calendar month. Recorded history only.</p>{analysis.timing.rows.length ? <table><thead><tr><th>Stage movement</th><th>Selected period</th><th>Last month</th><th>Change</th></tr></thead><tbody>{analysis.timing.rows.map(row => <tr key={row.path}><td>{row.path}</td><td>{duration(row.current)} <small>({row.count})</small></td><td>{duration(row.previous)} <small>({row.previousCount})</small></td><td>{row.current === null || row.previous === null ? "No comparison" : row.current === row.previous ? "Same" : duration(Math.abs(row.current - row.previous)) + (row.current < row.previous ? " faster" : " slower")}</td></tr>)}</tbody></table> : <p>No recorded transitions in either period.</p>}</div></>}
    </section>}
  </div>;
}
