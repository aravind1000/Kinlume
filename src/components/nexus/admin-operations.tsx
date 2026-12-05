"use client";

import { useEffect, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { operationsHealthSchema, type OperationsAgeBucket, type OperationsHealth } from "@/lib/operations/contract";
import { apiRequest } from "./api-client";
import { Button, LoadingState, Tag } from "./ui";

const queueLabels: Record<OperationsHealth["queues"][number]["kind"], string> = {
  EMAIL_JOBS: "Email jobs", EMAIL_DISPATCHES: "Email dispatches", BILLING_CHECKOUTS: "Checkout reconciliation",
  BILLING_WEBHOOKS: "Payment webhooks", BILLING_SUBSCRIPTIONS: "Subscription reconciliation",
  MODERATION_REVIEWS: "Safety reviews", MODERATION_APPEALS: "Member appeals", STORAGE_DELETION: "Private media cleanup",
};
const workerLabels: Record<OperationsHealth["workers"][number]["kind"], string> = {
  EMAIL_DELIVERY: "Email delivery", BILLING_RECONCILIATION: "Billing reconciliation", ACCOUNT_CLEANUP: "Account cleanup",
  STORAGE_CLEANUP: "Storage cleanup", MODERATION_EXPIRY: "Moderation expiry", MEDIA_RECONCILIATION: "Media reconciliation",
};
const ageLabels: Record<OperationsAgeBucket, string> = {
  NONE: "None", UNDER_5M: "Under 5 minutes", "5M_TO_15M": "5–15 minutes", "15M_TO_1H": "15–60 minutes",
  "1H_TO_24H": "1–24 hours", OVER_24H: "24 hours or more",
};
type State = { status: "loading" } | { status: "error" } | { status: "ready"; snapshot: OperationsHealth };

export function AdminOperations() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    apiRequest<unknown>("/api/admin/operations", { cache: "no-store", signal: controller.signal })
      .then((payload) => {
        const snapshot = operationsHealthSchema.parse(payload);
        if (!controller.signal.aborted) setState({ status: "ready", snapshot });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [attempt]);

  function refresh() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }

  if (state.status === "loading") return <section className="card" aria-label="Operational health"><LoadingState label="Loading operational health..." /></section>;
  if (state.status === "error") return <section className="card" aria-label="Operational health">
    <h2>Operational health unavailable</h2>
    <p role="alert">Operations health could not be loaded. Try again.</p>
    <Button variant="secondary" onClick={refresh}>Try again</Button>
  </section>;

  const { snapshot } = state;
  return <section className="admin-report-list" aria-label="Operational health">
    <div className="card">
      <header><h2><Activity size={18} aria-hidden="true" /> Operational health</h2><Button size="sm" variant="secondary" onClick={refresh}><RefreshCw size={14} aria-hidden="true" /> Refresh health</Button></header>
      <p>Current queue counts and worker checks. Due work includes items currently being processed.</p>
      <p><Tag tone="green">Database responding</Tag> <Tag tone={snapshot.readiness.migrations === "CURRENT" ? "green" : "coral"}>Migration ledger {snapshot.readiness.migrations === "CURRENT" ? "current" : "requires attention"}</Tag></p>
      <p>This snapshot does not check full schema admission.</p>
      <a href="/api/health/ready" target="_blank" rel="noreferrer">Open detailed readiness</a>
    </div>

    <div className="admin-overview-grid">
      {snapshot.queues.map((queue) => <section className="card" key={queue.kind} aria-label={queueLabels[queue.kind]}>
        <header><h3>{queueLabels[queue.kind]}</h3>{queue.deadLetters > 0 ? <Tag tone="coral">Needs review</Tag> : null}</header>
        <dl>
          <div><dt>Pending</dt><dd>{queue.pending.toLocaleString("en")}</dd></div>
          <div><dt>Due / awaiting review</dt><dd>{queue.due.toLocaleString("en")}</dd></div>
          <div><dt>Dead letters / quarantined</dt><dd>{queue.deadLetters.toLocaleString("en")}</dd></div>
          <div><dt>Oldest waiting</dt><dd>{ageLabels[queue.oldestDueAge]}</dd></div>
        </dl>
      </section>)}
      <section className="card" aria-label="Event replay retention">
        <header><h3>Event replay retention</h3></header>
        <dl>
          <div><dt>Retained events</dt><dd>{snapshot.events.retained.toLocaleString("en")}</dd></div>
          <div><dt>Expired awaiting cleanup</dt><dd>{snapshot.events.expired.toLocaleString("en")}</dd></div>
          <div><dt>Oldest cleanup delay</dt><dd>{ageLabels[snapshot.events.oldestExpiredAge]}</dd></div>
        </dl>
        <p>Delivery lag is not measured.</p>
      </section>
    </div>

    <section className="admin-table card" aria-label="Worker health">
      <header><h3>Worker health</h3><p>Missing runs stay visible until the scheduled worker completes a check.</p></header>
      <div className="admin-table-scroll"><table>
        <thead><tr><th scope="col">Worker</th><th scope="col">Last run</th><th scope="col">Lease</th><th scope="col">Last healthy check</th></tr></thead>
        <tbody>{snapshot.workers.map((worker) => <tr key={worker.kind}>
          <th scope="row">{workerLabels[worker.kind]}</th>
          <td><Tag tone={["FAILED", "INTERRUPTED"].includes(worker.state) ? "coral" : "neutral"}>{worker.state.toLowerCase().replaceAll("_", " ")}</Tag></td>
          <td>{worker.lease.toLowerCase()}</td>
          <td>{worker.lastHealthyAge === "NONE" ? "No successful check recorded" : `${ageLabels[worker.lastHealthyAge]} ago`}</td>
        </tr>)}</tbody>
      </table></div>
    </section>
  </section>;
}
