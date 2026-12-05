// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { CirclePostList, type CirclePost } from "@/components/nexus/circle-post-list";
import { NexusApiError } from "@/components/nexus/api-client";

const author = { id: "member/one", profile: { firstName: "Maya", lastName: "Shah", headline: "Product designer", avatarUrl: "/api/media/author-avatar" } };
const post: CirclePost = { id: "post/one", title: "A focused product question", sanitizedBody: "Which workflow should we validate with customers first?", type: "QUESTION", createdAt: "2026-09-30T23:30:00Z", author, _count: { comments: 0 } };
const comment = { id: "comment-one", postId: post.id, sanitizedBody: "Start with their most repeated task.", createdAt: "2026-09-30T23:35:00Z", author };
const endpoint = "/api/circle-posts/post%2Fone/comments";
function deferred<T = unknown>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((resolveValue, rejectValue) => { resolve = resolveValue; reject = rejectValue; }); return { promise, resolve, reject }; }
async function openComments() { fireEvent.click(screen.getByRole("button", { name: "Comments (0)" })); await screen.findByLabelText("Your comment"); }

describe("compact Circle discussions and comments", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.request.mockResolvedValue({ comments: [] }); });
  afterEach(() => cleanup());

  it("renders actual authors, avatars, post types and UTC-stable dates without invented social activity", () => {
    const view = render(<CirclePostList posts={[post]} joined />);
    expect(view.container.querySelector('.circle-post-card[data-post-id="post/one"]')).not.toBeNull();
    expect(screen.getByRole("heading", { name: post.title! })).toBeDefined();
    expect(screen.getByRole("link", { name: "Maya Shah" }).getAttribute("href")).toBe("/profile/member%2Fone");
    expect(screen.getByText("Product designer")).toBeDefined();
    expect(screen.getByText("Question")).toBeDefined();
    expect(screen.getByText("Sep 30, 2026").getAttribute("datetime")).toBe("2026-09-30T23:30:00.000Z");
    expect(screen.getByText("Sep 30, 2026").getAttribute("title")).toContain("UTC");
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(author.profile.avatarUrl);
    expect(screen.queryByRole("button", { name: /like|share|repost/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("preserves privacy-redacted author fields and falls back for an unavailable date", () => {
    const view = render(<CirclePostList posts={[{ ...post, createdAt: "invalid", author: { id: "hidden", profile: { firstName: null, lastName: null, headline: null, avatarUrl: null } } }]} joined={false} />);
    expect(screen.getByText("Kinlume member")).toBeDefined();
    expect(view.container.querySelector('a[href^="/profile/"]')).toBeNull();
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByText("Date unavailable")).toBeDefined();
    expect(screen.queryByText("Invalid Date")).toBeNull();
  });

  it("falls back on a failed authorized avatar and retries a changed URL", () => {
    const view = render(<CirclePostList posts={[post]} joined />);
    fireEvent.error(view.container.querySelector("img")!);
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByText("MS")).toBeDefined();
    view.rerender(<CirclePostList posts={[{ ...post, author: { ...author, profile: { ...author.profile, avatarUrl: "/api/media/new-avatar" } } }]} joined />);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("/api/media/new-avatar");
  });

  it("expands long text inline without unsafe HTML rendering", () => {
    const longText = `${"Thoughtful discussion context. ".repeat(20)}<script>alert('not executable')</script>`;
    const view = render(<CirclePostList posts={[{ ...post, sanitizedBody: longText }]} joined />);
    const more = screen.getByRole("button", { name: "Show more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById(more.getAttribute("aria-controls")!)?.querySelector("p");
    expect(body?.className).toContain("collapsed");
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    expect(body?.className).not.toContain("collapsed");
    expect(body?.textContent).toBe(longText);
    expect(view.container.querySelector("script")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(body?.className).toContain("collapsed");
  });

  it("also collapses many short paragraphs to keep cards compact", () => {
    render(<CirclePostList posts={[{ ...post, sanitizedBody: "One\nTwo\nThree\nFour\nFive\nSix" }]} joined />);
    expect(screen.getByRole("button", { name: "Show more" })).toBeDefined();
  });

  it("expands the full long title together with its controlled post content", () => {
    const title = "How should product teams prioritize customer research when deciding what to build next across many competing collaboration opportunities?";
    render(<CirclePostList posts={[{ ...post, title }]} joined />);
    const heading = screen.getByRole("heading", { name: title });
    const more = screen.getByRole("button", { name: "Show more" });
    const content = document.getElementById(more.getAttribute("aria-controls")!);
    expect(content?.contains(heading)).toBe(true);
    expect(content?.contains(screen.getByText(post.sanitizedBody))).toBe(true);
    expect(heading.className).toContain("titleCollapsed");
    fireEvent.click(more);
    expect(heading.className).not.toContain("titleCollapsed");
    expect(heading.textContent).toBe(title);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(heading.className).toContain("titleCollapsed");
  });

  it("keeps medium-length text compact while making every character available on expansion", () => {
    const body = "Practical collaboration context. ".repeat(10);
    expect(body.length).toBeGreaterThan(240);
    expect(body.length).toBeLessThan(400);
    render(<CirclePostList posts={[{ ...post, sanitizedBody: body }]} joined />);
    const more = screen.getByRole("button", { name: "Show more" });
    const text = document.getElementById(more.getAttribute("aria-controls")!)?.querySelector("p");
    expect(text?.className).toContain("collapsed");
    fireEvent.click(more);
    expect(text?.className).not.toContain("collapsed");
    expect(text?.textContent).toBe(body);
  });

  it("loads comments only when opened and displays real authors and replies", async () => {
    mocks.request.mockResolvedValue({ comments: [comment] });
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    expect(await screen.findByText(comment.sanitizedBody)).toBeDefined();
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(`${endpoint}?limit=20`, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getAllByRole("link", { name: "Maya Shah" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Hide comments" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Your comment").getAttribute("rows")).toBe("2");
    expect(screen.getByLabelText("Your comment").getAttribute("maxlength")).toBe("3000");
    fireEvent.click(screen.getByRole("button", { name: "Hide comments" }));
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.getByRole("button", { name: "Comments (0)" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps public discussion comments readable without allowing a non-member to post", async () => {
    mocks.request.mockResolvedValue({ comments: [comment] });
    render(<CirclePostList posts={[post]} joined={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Comments (0)" }));
    await screen.findByText(comment.sanitizedBody);
    expect(screen.getByText("Join this Circle to comment.")).toBeDefined();
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.queryByRole("button", { name: "Post comment" })).toBeNull();
  });

  it("shows loading and retry separately from empty comments, retrying GET only", async () => {
    const first = deferred();
    mocks.request.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ comments: [] });
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    expect(screen.getByRole("status").textContent).toContain("Loading comments");
    expect(screen.queryByText("No comments yet.")).toBeNull();
    await act(async () => first.resolve({ invalid: [] }));
    expect((await screen.findByRole("alert")).textContent).toContain("Comments could not be loaded.");
    expect(screen.queryByText("No comments yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry comments" }));
    await screen.findByText("No comments yet.");
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  });

  it("does not expose a malformed or cross-post comment payload", async () => {
    mocks.request.mockResolvedValue({ comments: [{ ...comment, postId: "another-post", sanitizedBody: "Unauthorized thread text" }] });
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    await screen.findByRole("alert");
    expect(screen.queryByText("Unauthorized thread text")).toBeNull();
    expect(screen.queryByText("No comments yet.")).toBeNull();
  });

  it("publishes once, trims the draft and updates the count only after confirmation", async () => {
    const sending = deferred();
    const changed = vi.fn();
    let sent = false;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") { sent = true; return sending.promise; }
      return Promise.resolve({ comments: sent ? [comment] : [] });
    });
    render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    await screen.findByText("No comments yet.");
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: `  ${comment.sanitizedBody}  ` } });
    const form = screen.getByLabelText("Your comment").closest("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST", body: JSON.stringify({ body: comment.sanitizedBody }), signal: expect.any(AbortSignal) }));
    expect(screen.getByRole("button", { name: "Hide comments" }).hasAttribute("disabled")).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText("0 comments")).toBeDefined();
    await act(async () => sending.resolve({ comment }));
    await screen.findByText(comment.sanitizedBody);
    expect(screen.getByText("1 comment")).toBeDefined();
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", "");
    expect(changed).toHaveBeenCalledExactlyOnceWith(post.id);
    expect(screen.getAllByText(comment.sanitizedBody)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Hide comments" }));
    expect(screen.getByRole("button", { name: "Comments (1)" })).toBeDefined();
  });

  it("does not double-count when the parent updates its confirmed post count", async () => {
    mocks.request.mockImplementation((url: string, init?: RequestInit) => Promise.resolve(init?.method === "POST" ? { comment } : { comments: [] }));
    const view = render(<CirclePostList posts={[post]} joined />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText("1 comment");
    view.rerender(<CirclePostList posts={[{ ...post, _count: { comments: 1 } }]} joined />);
    expect(screen.getByText("1 comment")).toBeDefined();
    expect(screen.queryByText("2 comments")).toBeNull();
  });

  it("preserves a rejected draft and lets the user retry deliberately", async () => {
    let attempts = 0;
    const changed = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? (++attempts === 1 ? Promise.reject(new NexusApiError("Publishing is temporarily unavailable.", 503, "SERVICE_UNAVAILABLE")) : Promise.resolve({ comment })) : Promise.resolve({ comments: [] }));
    render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Publishing is temporarily unavailable.");
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", comment.sanitizedBody);
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText("1 comment");
    expect(attempts).toBe(2);
    expect(screen.queryByText("Publishing is temporarily unavailable.")).toBeNull();
  });

  it.each([{}, { comment: { ...comment, postId: "another-post" } }, { comment: { ...comment, postId: undefined } }])("rejects unconfirmed creation payload %j without clearing the draft", async (payload) => {
    const changed = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => Promise.resolve(init?.method === "POST" ? payload : { comments: [] }));
    render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Your draft is still here.");
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", "Keep this draft");
    expect(changed).not.toHaveBeenCalled();
  });

  it("never sends a blank or oversized comment even if a submit event bypasses browser validation", async () => {
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    const field = screen.getByLabelText("Your comment");
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.submit(field.closest("form")!);
    fireEvent.change(field, { target: { value: "x".repeat(3001) } });
    fireEvent.submit(field.closest("form")!);
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });

  it("keeps confirmed comments if the follow-up GET fails and retries without another POST", async () => {
    let getCalls = 0;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve({ comment });
      getCalls += 1;
      if (getCalls === 2) return Promise.reject(new Error("offline"));
      return Promise.resolve({ comments: getCalls === 1 ? [] : [comment] });
    });
    render(<CirclePostList posts={[post]} joined />);
    await openComments(); await screen.findByText("No comments yet.");
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByRole("alert");
    expect(screen.getByText(comment.sanitizedBody)).toBeDefined();
    expect(screen.getByText("1 comment")).toBeDefined();
    expect(screen.queryByText("No comments yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry comments" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(screen.getAllByText(comment.sanitizedBody)).toHaveLength(1);
  });

  it("treats a fresh authorized GET as authoritative when a confirmed comment has been removed", async () => {
    const refresh = deferred();
    let gets = 0;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? Promise.resolve({ comment }) : (++gets === 1 ? Promise.resolve({ comments: [] }) : refresh.promise));
    render(<CirclePostList posts={[post]} joined />);
    await openComments(); await screen.findByText("No comments yet.");
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText(comment.sanitizedBody);
    await act(async () => refresh.resolve({ comments: [] }));
    await screen.findByText("No comments yet.");
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
  });

  it("confirms a successful reply beyond the first page without retaining unauthorized cached content", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({ ...comment, id: `earlier-${index}`, sanitizedBody: `Earlier available comment ${index + 1}` }));
    const newComment = { ...comment, id: "comment-101", sanitizedBody: "The latest reply outside the first page." };
    mocks.request.mockImplementation((url: string, init?: RequestInit) => Promise.resolve(init?.method === "POST" ? { comment: newComment } : { comments: firstPage, nextCursor: "next-page" }));
    render(<CirclePostList posts={[post]} joined />);
    await openComments(); await screen.findByText("Earlier available comment 20");
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: newComment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText("Comment published. Load more comments to see newer contributions.");
    expect(screen.queryByText(newComment.sanitizedBody)).toBeNull();
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", "");
    expect(screen.getAllByText(/^Earlier available comment /)).toHaveLength(20);
    expect(screen.getByRole("button", { name: "Load more comments" })).toBeDefined();
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it.each([401, 403, 404])("clears comments and closes composing after POST %i until an explicit access recheck", async (status) => {
    const changed = vi.fn();
    const recovery = deferred();
    let gets = 0;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.reject(new NexusApiError("Posting access has been revoked.", status, "ACCESS_DENIED"));
      return ++gets === 1 ? Promise.resolve({ comments: [comment] }) : recovery.promise;
    });
    render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: "An unpublished personal draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Posting access has been revoked.");
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.queryByText("No comments yet.")).toBeNull();
    expect(screen.getByRole("button", { name: "Hide comments" }).hasAttribute("disabled")).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry comments" }));
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    await act(async () => recovery.resolve({ comments: [comment] }));
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", "An unpublished personal draft");
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("does not let an older successful GET reopen composing after a newer POST access denial", async () => {
    const initial = deferred();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? Promise.reject(new NexusApiError("Access revoked.", 403, "FORBIDDEN")) : initial.promise);
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: "A draft awaiting authorization" } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByRole("alert");
    await act(async () => initial.resolve({ comments: [comment] }));
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.getByText("Commenting is unavailable. Retry comments to check your access.")).toBeDefined();
  });

  it.each([401, 403, 404])("clears cached comments on GET %i and keeps composing closed until authorization is rechecked", async (status) => {
    const deniedRefresh = deferred();
    const recoveredRefresh = deferred();
    const newComment = { ...comment, id: "new-comment", sanitizedBody: "A newly published reply." };
    let gets = 0;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve({ comment: newComment });
      gets += 1;
      return gets === 1 ? Promise.resolve({ comments: [comment] }) : gets === 2 ? deniedRefresh.promise : recoveredRefresh.promise;
    });
    render(<CirclePostList posts={[post]} joined />);
    await openComments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: newComment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText(newComment.sanitizedBody);
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: "Keep this later draft" } });
    await act(async () => deniedRefresh.reject(new NexusApiError("Comment access is unavailable.", status, "ACCESS_DENIED")));
    await screen.findByRole("alert");
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
    expect(screen.queryByText(newComment.sanitizedBody)).toBeNull();
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.queryByText("No comments yet.")).toBeNull();
    expect(screen.getByText("Commenting is unavailable. Retry comments to check your access.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry comments" }));
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    await act(async () => recoveredRefresh.resolve({ comments: [comment] }));
    await screen.findByText(comment.sanitizedBody);
    expect(screen.getByLabelText("Your comment")).toHaveProperty("value", "Keep this later draft");
    expect(screen.queryByText(newComment.sanitizedBody)).toBeNull();
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("aborts an in-flight comment when an authoritative access check fails", async () => {
    const initial = deferred();
    const submission = deferred();
    const changed = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? submission.promise : initial.promise);
    render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    const signal = mocks.request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.signal as AbortSignal;
    await act(async () => initial.reject(new NexusApiError("Access revoked.", 403, "FORBIDDEN")));
    await screen.findByRole("alert");
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Hide comments" }).hasAttribute("disabled")).toBe(false);
    await act(async () => submission.resolve({ comment }));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
    expect(screen.queryByLabelText("Your comment")).toBeNull();
  });

  it("discards a pre-publication GET that resolves after a successful comment", async () => {
    const older = deferred();
    let getCalls = 0;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? Promise.resolve({ comment }) : (++getCalls === 1 ? older.promise : Promise.resolve({ comments: [comment] })));
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    const initialSignal = mocks.request.mock.calls[0]?.[1]?.signal as AbortSignal;
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    await screen.findByText("1 comment");
    await act(async () => older.resolve({ comments: [{ ...comment, id: "stale", sanitizedBody: "Stale contents" }] }));
    expect(initialSignal.aborted).toBe(true);
    expect(screen.queryByText("Stale contents")).toBeNull();
    expect(screen.getByText(comment.sanitizedBody)).toBeDefined();
  });

  it("aborts a closed thread's GET and ignores its late response", async () => {
    const waiting = deferred();
    mocks.request.mockReturnValue(waiting.promise);
    render(<CirclePostList posts={[post]} joined />);
    await openComments();
    const signal = mocks.request.mock.calls[0]?.[1]?.signal as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: "Hide comments" }));
    expect(signal.aborted).toBe(true);
    await act(async () => waiting.resolve({ comments: [comment] }));
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
  });

  it("does not apply a late comment success to a different post", async () => {
    const waiting = deferred();
    const changed = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? waiting.promise : Promise.resolve({ comments: [] }));
    const view = render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    const signal = mocks.request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.signal as AbortSignal;
    view.rerender(<CirclePostList posts={[{ ...post, id: "post-two", title: "Another discussion" }]} joined onCommentAdded={changed} />);
    expect(signal.aborted).toBe(true);
    await act(async () => waiting.resolve({ comment }));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Comments (0)" })).toBeDefined();
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
  });

  it("revokes the composer and ignores a pending response when membership is lost", async () => {
    const waiting = deferred();
    const changed = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => init?.method === "POST" ? waiting.promise : Promise.resolve({ comments: [] }));
    const view = render(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await openComments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    view.rerender(<CirclePostList posts={[post]} joined={false} onCommentAdded={changed} />);
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.getByText("Join this Circle to comment.")).toBeDefined();
    await act(async () => waiting.resolve({ comment }));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText("0 comments")).toBeDefined();
    expect(screen.getByRole("button", { name: "Hide comments" }).hasAttribute("disabled")).toBe(false);
    view.rerender(<CirclePostList posts={[post]} joined onCommentAdded={changed} />);
    await screen.findByText("No comments yet.");
    expect(screen.getByLabelText("Your comment")).toHaveProperty("disabled", false);
  });

  it("keeps comment controls and expansion scoped to each post", async () => {
    const view = render(<CirclePostList posts={[post, { ...post, id: "post-two", title: "Second question", sanitizedBody: "A second topic. ".repeat(50) }]} joined />);
    const first = view.container.querySelector('[data-post-id="post/one"]') as HTMLElement;
    const second = view.container.querySelector('[data-post-id="post-two"]') as HTMLElement;
    fireEvent.click(within(second).getByRole("button", { name: "Show more" }));
    expect(within(first).queryByRole("button", { name: "Show less" })).toBeNull();
    fireEvent.click(within(first).getByRole("button", { name: "Comments (0)" }));
    await within(first).findByLabelText("Your comment");
    expect(within(second).queryByLabelText("Your comment")).toBeNull();
    expect(mocks.request.mock.calls.every(([url]) => url === `${endpoint}?limit=20`)).toBe(true);
  });
});
