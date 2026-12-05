import { LoaderCircle } from "lucide-react";

export default function Loading() {
  // Keep fallbacks independent of client barrels: this Next version does not
  // attach the request nonce to auxiliary fallback JavaScript chunks.
  return (
    <main className="standalone-state" id="main-content">
      <div className="loading-state" role="status">
        <LoaderCircle className="spin" size={22} aria-hidden="true" />
        <span>Kinlume is connecting the dots…</span>
      </div>
    </main>
  );
}
