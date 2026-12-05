"use client";

import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/nexus/ui";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("Kinlume route error", error);
  }, [error]);

  return (
    <main className="standalone-state">
      <div className="state-card">
        <span className="state-card-icon"><AlertTriangle size={26} /></span>
        <p className="eyebrow">A temporary disconnect</p>
        <h1>We lost one of the threads.</h1>
        <p>Your data is safe. Try loading this view again; if the problem continues, come back in a moment.</p>
        <Button onClick={reset}><RefreshCw size={16} /> Try again</Button>
      </div>
    </main>
  );
}
