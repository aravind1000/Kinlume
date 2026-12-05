// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import { HomeOverview } from "@/components/nexus/home-overview";

afterEach(cleanup);

const completedProfile = { user: {
  profile: { headline: "Product engineer", currentFocus: "An accessible community platform" },
  skills: [{ status: "ACTIVE" }],
  goals: [{ status: "ACTIVE" }],
  needs: [{ status: "ACTIVE" }],
} };

describe("compact personal home overview", () => {
  it("keeps the completed profile concise while preserving discovery and saved people routes", () => {
    render(<HomeOverview profile={completedProfile} events={{ events: [] }} eventsUnavailable={false} />);
    expect(screen.getByRole("region", { name: "Your next steps" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your next move", level: 2 })).toBeTruthy();
    const progress = screen.getByRole("progressbar", { name: "Profile signals completed" });
    expect(progress.getAttribute("value")).toBe("5");
    expect(progress.getAttribute("max")).toBe("5");
    expect(screen.getByText("You’re ready to make a connection.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Discover people" }).getAttribute("href")).toBe("/discover");
    expect(screen.getByRole("link", { name: "Saved people" }).getAttribute("href")).toBe("/matches?view=saved");
    expect(screen.queryByText("Make room for possibility")).toBeNull();
    expect(screen.queryByText("Good things on the horizon")).toBeNull();
  });

  it("shows only the next two incomplete signals and their real edit destination", () => {
    render(<HomeOverview profile={{ user: { profile: {} } }} events={{ events: [] }} eventsUnavailable={false} />);
    expect(screen.getByRole("progressbar", { name: "Profile signals completed" }).getAttribute("value")).toBe("0");
    expect(screen.getByRole("link", { name: /Introduce yourself/ }).getAttribute("href")).toBe("/profile/edit");
    expect(screen.getByRole("link", { name: /Choose your current focus/ }).getAttribute("href")).toBe("/profile/edit");
    expect(screen.queryByRole("link", { name: /Share your skills/ })).toBeNull();
    expect(screen.queryByText("You’re ready to make a connection.")).toBeNull();
  });

  it("keeps the pending calendar distinct from empty and error states", () => {
    render(<HomeOverview profile={completedProfile} events={null} eventsUnavailable={false} eventsPending />);
    expect(screen.getByRole("heading", { name: "Your upcoming events", level: 2 })).toBeTruthy();
    expect(screen.getByText("Loading your upcoming events…")).toBeTruthy();
    expect(screen.queryByText(/An interesting room/)).toBeNull();
    expect(screen.queryByText(/Your calendar couldn’t load/)).toBeNull();
    expect(screen.getByRole("link", { name: "Explore events" }).getAttribute("href")).toBe("/events");
  });

  it("preserves calendar recovery and profile actions if events are unavailable", () => {
    render(<HomeOverview profile={completedProfile} events={null} eventsUnavailable />);
    expect(screen.getByText("Your calendar couldn’t load. Open Events to try again.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Explore events" }).getAttribute("href")).toBe("/events");
    expect(screen.getByRole("link", { name: "Discover people" })).toBeTruthy();
    expect(screen.queryByText("Loading your upcoming events…")).toBeNull();
  });

  it("renders actual upcoming events without invalid or cancelled calendar entries", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    render(<HomeOverview profile={completedProfile} events={{ events: [
      { id: "invalid", title: "Invalid event", startsAt: "not-a-date" },
      { id: "cancelled", title: "Cancelled event", startsAt: future, cancelledAt: future },
      { id: "past", title: "Past event", startsAt: "2020-01-01T00:00:00.000Z" },
      { id: "team/learning", title: "A thoughtful conversation about accessible product design", startsAt: future, attendees: [{ status: "WAITLISTED" }] },
    ] }} eventsUnavailable={false} />);
    expect(screen.getByRole("link", { name: /A thoughtful conversation/ }).getAttribute("href")).toBe("/events/team%2Flearning");
    expect(screen.getByText(/Waitlisted/)).toBeTruthy();
    for (const title of ["Invalid event", "Cancelled event", "Past event"]) expect(screen.queryByText(title)).toBeNull();
  });
});
