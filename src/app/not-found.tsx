import { Compass } from "lucide-react";

export default function NotFound() {
  return (
    <main className="standalone-state" id="main-content">
      <div className="state-card">
        <span className="state-card-icon"><Compass size={27} aria-hidden="true" /></span>
        <p className="eyebrow">404 · Off the map</p>
        <h1>This connection doesn&apos;t exist.</h1>
        <p>The page may have moved, or the link may no longer be available.</p>
        {/* Native navigation works even if hydration failed and avoids a nonce-less fallback client chunk. */}
        <a className="button button-primary" href="/home">Return to Kinlume</a>
      </div>
    </main>
  );
}
