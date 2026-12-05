// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NexusApiError } from "@/components/nexus/api-client";
import { PlanLimitNotice, recoveryFromError } from "@/components/nexus/plan-limit-notice";

afterEach(cleanup);

describe("plan-limit recovery", () => {
  it("announces the exact server message and links to the plan comparison once", () => {
    const recovery = recoveryFromError(new NexusApiError("Daily search allowance reached.", 429, "PLAN_LIMIT_REACHED"), "Generic outage");
    render(<PlanLimitNotice recovery={recovery} />);
    expect(screen.getByRole("alert").textContent).toContain("Daily search allowance reached.");
    const links = screen.getAllByRole("link", { name: "Compare plans" });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("/billing#compare-plans-title");
  });

  it("keeps ordinary failures free of upgrade actions", () => {
    for (const error of [new NexusApiError("Forbidden", 403, "FORBIDDEN"), new NexusApiError("Provider unavailable", 503, "PROVIDER_ERROR"), new Error("Offline")]) {
      const recovery = recoveryFromError(error, "Generic outage");
      const { unmount } = render(<PlanLimitNotice recovery={recovery} />);
      expect(screen.getByRole("alert").textContent).toContain("Generic outage");
      expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
      unmount();
    }
  });
});
