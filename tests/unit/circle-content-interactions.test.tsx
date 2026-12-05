// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { CirclePostList, type CirclePost } from "@/components/nexus/circle-post-list";
import { NexusApiError } from "@/components/nexus/api-client";

const rights = { canEdit: true, canDelete: true, canModerate: true, canComment: true, canReact: true, canSave: true, canResolve: true };
const post: CirclePost = { id: "post-1", circleId: "circle-1", title: "A practical question", sanitizedBody: "Which workflow should we validate first?", type: "QUESTION", createdAt: "2026-10-01T10:00:00Z", _count: { comments: 0 }, viewer: rights, reaction: { count: 0, active: false }, saved: false, isPinned: false, isLocked: false, isResolved: false };
const comment = { id: "comment-1", postId: post.id, parentId: null, sanitizedBody: "Begin with a recurring customer task.", createdAt: "2026-10-01T10:01:00Z", viewer: rights, reaction: { count: 0, active: false }, _count: { replies: 1 } };
const reply = { ...comment, id: "reply-1", parentId: comment.id, sanitizedBody: "I can help interview those customers.", _count: { replies: 0 } };
function deferred() { let resolve!: (value: unknown) => void; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function postMenu() { fireEvent.click(screen.getByLabelText("Post actions")); }
async function comments() { fireEvent.click(screen.getByRole("button", { name: "Comments (0)" })); await screen.findByLabelText("Your comment"); }

describe("Circle discussion interactions", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.request.mockResolvedValue({ comments: [], nextCursor: null }); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("shows only server-authorized edit, delete, moderation and resolve actions", () => {
    render(<CirclePostList posts={[{ ...post, viewer: { canComment: false, canReact: false, canSave: false } }]} joined={false} />);
    postMenu();
    for (const name of ["Edit post", "Delete post", "Pin post", "Lock discussion", "Mark resolved"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("button", { name: "Helpful" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Save post" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("link", { name: "Report post" }).getAttribute("href")).toBe("/report?circlePost=post-1");
  });

  it("persists a helpful toggle only after a valid server response", async () => {
    const pending = deferred(); const changed = vi.fn(); mocks.request.mockReturnValue(pending.promise);
    render(<CirclePostList posts={[post]} joined onPostChanged={changed} />);
    const helpful = screen.getByRole("button", { name: "Helpful" });
    act(() => { fireEvent.click(helpful); fireEvent.click(helpful); });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(helpful.getAttribute("aria-pressed")).toBe("false");
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1/reaction", expect.objectContaining({ method: "PUT", body: '{"active":true}' }));
    await act(async () => pending.resolve({ reaction: { count: 1, active: true } }));
    expect(helpful.getAttribute("aria-pressed")).toBe("true");
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ reaction: { count: 1, active: true } }));
    mocks.request.mockResolvedValue({ reaction: { count: 0, active: false } });
    fireEvent.click(helpful);
    await waitFor(() => expect(helpful.getAttribute("aria-pressed")).toBe("false"));
  });

  it("does not invent a reaction count after a malformed response", async () => {
    mocks.request.mockResolvedValue({ reaction: { count: -1, active: true } });
    render(<CirclePostList posts={[post]} joined />);
    fireEvent.click(screen.getByRole("button", { name: "Helpful" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Helpful" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("persists save and unsave using the real post endpoint", async () => {
    mocks.request.mockResolvedValueOnce({ saved: true }).mockResolvedValueOnce({ saved: false });
    render(<CirclePostList posts={[post]} joined />);
    fireEvent.click(screen.getByRole("button", { name: "Save post" }));
    const saved = await screen.findByRole("button", { name: "Saved post" });
    expect(saved.getAttribute("aria-pressed")).toBe("true");
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1/save", expect.objectContaining({ method: "PUT", body: '{"saved":true}' }));
    fireEvent.click(saved); await screen.findByRole("button", { name: "Save post" });
    expect(mocks.request).toHaveBeenLastCalledWith("/api/circle-posts/post-1/save", expect.objectContaining({ body: '{"saved":false}' }));
  });

  it("preserves an edit draft on failure and applies only the confirmed post projection", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Try again later.", 503)).mockResolvedValueOnce({ post: { ...post, sanitizedBody: "An improved question", editedAt: "2026-10-01T10:30:00Z" } });
    render(<CirclePostList posts={[post]} joined />);
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    const dialog = screen.getByRole("dialog", { name: "Edit post" });
    fireEvent.change(within(dialog).getByLabelText("Post text"), { target: { value: "An improved question" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Try again later.");
    expect(within(dialog).getByLabelText("Post text")).toHaveProperty("value", "An improved question");
    expect(screen.getByText(post.sanitizedBody)).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await screen.findByText("An improved question");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Edited")).toBeDefined();
  });

  it("requires explicit post deletion confirmation and validates the deleted id", async () => {
    const deleted = vi.fn();
    mocks.request.mockResolvedValueOnce({ deleted: true, id: "other" }).mockResolvedValueOnce({ deleted: true, id: post.id });
    render(<CirclePostList posts={[post]} joined onPostDeleted={deleted} />);
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Delete post" }));
    let dialog = screen.getByRole("dialog", { name: "Delete post?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mocks.request).not.toHaveBeenCalled();
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Delete post" })); dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm delete post" }));
    await within(dialog).findByRole("alert"); expect(deleted).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm delete post" }));
    await waitFor(() => expect(deleted).toHaveBeenCalledExactlyOnceWith(post.id));
    expect(screen.queryByText(post.sanitizedBody)).toBeNull();
  });

  it.each([
    ["Pin post", "isPinned", "Pinned", "Unpin post"],
    ["Lock discussion", "isLocked", "Locked discussion", "Unlock discussion"],
    ["Mark resolved", "isResolved", "Resolved", "Reopen question"],
  ])("confirms %s and exposes the resulting state", async (action, field, badge, reverse) => {
    mocks.request.mockResolvedValue({ post: { ...post, [field]: true } });
    render(<CirclePostList posts={[post]} joined />);
    postMenu(); fireEvent.click(screen.getByRole("button", { name: action }));
    await screen.findByText(badge);
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ [field]: true }) }));
    postMenu(); expect(screen.getByRole("button", { name: reverse })).toBeDefined();
  });

  it("prevents locked discussion comments while retaining authorized helpful and edit controls", async () => {
    mocks.request.mockResolvedValue({ comments: [comment], nextCursor: null });
    render(<CirclePostList posts={[{ ...post, isLocked: true, viewer: { ...rights, canComment: false } }]} joined />);
    fireEvent.click(screen.getByRole("button", { name: "Comments (0)" }));
    await screen.findByText(comment.sanitizedBody);
    expect(screen.queryByLabelText("Your comment")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Helpful" }).every((button) => !button.hasAttribute("disabled"))).toBe(true);
    postMenu(); expect(screen.getByRole("button", { name: "Edit post" })).toBeDefined();
  });

  it("copies a real deep link to the correct post", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<CirclePostList posts={[post]} joined />);
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Copy post link" }));
    await screen.findByText("Post link copied.");
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/circles/circle-1?post=post-1`);
  });

  it("appends cursor pages without dropping earlier comments or duplicating overlapping records", async () => {
    mocks.request.mockImplementation((url: string) => Promise.resolve(url.includes("cursor=") ? { comments: [comment, { ...comment, id: "comment-2", sanitizedBody: "Another useful suggestion" }], nextCursor: null } : { comments: [comment], nextCursor: "opaque/next" }));
    render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.click(screen.getByRole("button", { name: "Load more comments" }));
    await screen.findByText("Another useful suggestion");
    expect(screen.getAllByText(comment.sanitizedBody)).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1/comments?limit=20&cursor=opaque%2Fnext", expect.anything());
    expect(screen.queryByRole("button", { name: "Load more comments" })).toBeNull();
  });

  it("retains earlier pages and retries only GET when loading more fails", async () => {
    let attempts = 0;
    mocks.request.mockImplementation((url: string) => url.includes("cursor=") ? (++attempts === 1 ? Promise.reject(new Error("Offline")) : Promise.resolve({ comments: [reply], nextCursor: null })) : Promise.resolve({ comments: [comment], nextCursor: "next" }));
    render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.click(screen.getByRole("button", { name: "Load more comments" })); await screen.findByRole("alert");
    expect(screen.getByText(comment.sanitizedBody)).toBeDefined();
    mocks.request.mockImplementation(() => Promise.resolve({ comments: [{ ...reply, parentId: null }], nextCursor: null }));
    fireEvent.click(screen.getByRole("button", { name: "Load more comments" })); await screen.findByText(reply.sanitizedBody);
    expect(mocks.request.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  });

  it("loads and posts one-level replies against the correct parent and updates the count", async () => {
    let submitted = false; const added = vi.fn();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") { submitted = true; return Promise.resolve({ comment: reply }); }
      return Promise.resolve({ comments: url.includes("parentId=") ? submitted ? [reply] : [] : [comment], nextCursor: null });
    });
    const view = render(<CirclePostList posts={[post]} joined onCommentAdded={added} />); await comments(); await screen.findByText(comment.sanitizedBody);
    const root = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    fireEvent.click(within(root).getByRole("button", { name: "Reply" }));
    const field = await screen.findByLabelText("Your reply"); fireEvent.change(field, { target: { value: reply.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" })); await screen.findByText(reply.sanitizedBody);
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1/comments", expect.objectContaining({ method: "POST", body: JSON.stringify({ body: reply.sanitizedBody, parentId: comment.id }) }));
    expect(added).toHaveBeenCalledExactlyOnceWith(post.id);
    const replyArticle = view.container.querySelector('[data-comment-id="reply-1"]') as HTMLElement;
    expect(within(replyArticle).queryByRole("button", { name: "Reply" })).toBeNull();
    expect(within(replyArticle).getByRole("link", { name: "Report comment" }).getAttribute("href")).toBe("/report?circleComment=reply-1");
  });

  it("edits a comment only when the returned association matches the current thread", async () => {
    let mutations = 0;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => Promise.resolve(options?.method === "PATCH" ? { comment: { ...comment, postId: ++mutations === 1 ? "another-post" : post.id, sanitizedBody: "Improved comment", editedAt: "2026-10-01T11:00:00Z" } } : { comments: [comment], nextCursor: null }));
    const view = render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    const root = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    fireEvent.click(within(root).getByLabelText("Comment actions")); fireEvent.click(within(root).getByRole("button", { name: "Edit comment" }));
    const dialog = screen.getByRole("dialog", { name: "Edit comment" });
    fireEvent.change(within(dialog).getByLabelText("Comment text"), { target: { value: "Improved comment" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" })); await within(dialog).findByRole("alert");
    expect(within(root).getByText(comment.sanitizedBody)).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Improved comment")).toBeDefined();
  });

  it("refetches promoted replies after deleting a root comment instead of deleting its discussion", async () => {
    let deleted = false;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (options?.method === "DELETE") { deleted = true; return Promise.resolve({ deleted: true, id: comment.id }); }
      return Promise.resolve({ comments: deleted ? [{ ...reply, parentId: null }] : [comment], nextCursor: null });
    });
    const view = render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    const root = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    fireEvent.click(within(root).getByLabelText("Comment actions")); fireEvent.click(within(root).getByRole("button", { name: "Delete comment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete comment" }));
    await screen.findByText(reply.sanitizedBody);
    expect(screen.queryByText(comment.sanitizedBody)).toBeNull();
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-comments/comment-1", expect.objectContaining({ method: "DELETE" }));
  });

  it("clears post context when an interaction returns an explicit authorization denial", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Access denied", 403));
    render(<CirclePostList posts={[post]} joined />);
    fireEvent.click(screen.getByRole("button", { name: "Helpful" }));
    await screen.findByRole("alert");
    expect(screen.queryByText(post.sanitizedBody)).toBeNull();
    expect(screen.queryByRole("button", { name: "Helpful" })).toBeNull();
  });

  it("hides reporting when the server explicitly disallows it for the post and comments", async () => {
    mocks.request.mockResolvedValue({ comments: [{ ...comment, viewer: { ...rights, canReport: false } }], nextCursor: null });
    const view = render(<CirclePostList posts={[{ ...post, viewer: { ...rights, canReport: false } }]} joined />);
    postMenu(); expect(screen.queryByRole("link", { name: "Report post" })).toBeNull();
    await comments(); await screen.findByText(comment.sanitizedBody);
    const row = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    fireEvent.click(within(row).getByLabelText("Comment actions"));
    expect(within(row).queryByRole("link", { name: "Report comment" })).toBeNull();
  });

  it("preserves an explicit reporting denial from a confirmed post update", async () => {
    mocks.request.mockResolvedValue({ post: { ...post, isPinned: true, viewer: { ...rights, canReport: false } } });
    render(<CirclePostList posts={[post]} joined />);
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Pin post" }));
    await screen.findByText("Pinned"); postMenu();
    expect(screen.queryByRole("link", { name: "Report post" })).toBeNull();
  });

  it("returns focus to the visible actions summary after cancelling and saving an edit", async () => {
    mocks.request.mockResolvedValue({ post: { ...post, sanitizedBody: "Confirmed edit" } });
    render(<CirclePostList posts={[post]} joined />);
    const summary = screen.getByLabelText("Post actions");
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(summary));
    postMenu(); fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    fireEvent.change(screen.getByLabelText("Post text"), { target: { value: "Confirmed edit" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Confirmed edit");
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });

  it("moves focus to the next post after a confirmed deletion", async () => {
    mocks.request.mockResolvedValue({ deleted: true, id: post.id });
    render(<CirclePostList posts={[post, { ...post, id: "post-2" }]} joined />);
    const [first, next] = screen.getAllByLabelText("Post actions");
    if (!first || !next) throw new Error("Expected both post menus");
    fireEvent.click(first); fireEvent.click(within(first.closest("article") as HTMLElement).getByRole("button", { name: "Delete post" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete post" }));
    await waitFor(() => expect(document.activeElement).toBe(next));
  });

  it("ends an invalidated refresh after a confirmed comment reaction without accepting its stale GET", async () => {
    const refresh = deferred(); let gets = 0;
    const created = { ...comment, id: "comment-2", sanitizedBody: "A new contribution" };
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith("/reaction")) return Promise.resolve({ reaction: { count: 1, active: true } });
      if (options?.method === "POST") return Promise.resolve({ comment: created });
      return ++gets === 1 ? Promise.resolve({ comments: [comment], nextCursor: null }) : refresh.promise;
    });
    const view = render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: created.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" })); await screen.findByText(created.sanitizedBody);
    await waitFor(() => expect(gets).toBe(2)); expect(screen.getByText(/Loading comments/)).toBeDefined();
    const row = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    const helpful = within(row).getByRole("button", { name: "Helpful" }); fireEvent.click(helpful);
    await waitFor(() => expect(helpful.getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByText(/Loading comments/)).toBeNull();
    await act(async () => refresh.resolve({ comments: [comment], nextCursor: null }));
    expect(helpful.getAttribute("aria-pressed")).toBe("true"); expect(screen.getByText(created.sanitizedBody)).toBeDefined();
  });

  it("keeps the thread open while either of two independent composers is still submitting", async () => {
    const rootRequest = deferred(); const replyRequest = deferred(); let rootSaved = false; let replySaved = false;
    const created = { ...comment, id: "comment-2", sanitizedBody: "Independent new comment" };
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (options?.method === "POST") return JSON.parse(String(options.body)).parentId ? replyRequest.promise : rootRequest.promise;
      return Promise.resolve({ comments: url.includes("parentId=") ? replySaved ? [reply] : [] : rootSaved ? [comment, created] : [comment], nextCursor: null });
    });
    render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.click(screen.getByRole("button", { name: "Reply" })); await screen.findByLabelText("Your reply");
    fireEvent.change(screen.getByLabelText("Your reply"), { target: { value: reply.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: created.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    const hide = screen.getByRole("button", { name: "Hide comments" }); expect(hide.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Hide replies" }).hasAttribute("disabled")).toBe(true);
    rootSaved = true; await act(async () => rootRequest.resolve({ comment: created }));
    await screen.findByText(created.sanitizedBody); expect(hide.hasAttribute("disabled")).toBe(true);
    replySaved = true; await act(async () => replyRequest.resolve({ comment: reply }));
    await screen.findByText(reply.sanitizedBody);
    await waitFor(() => expect(hide.hasAttribute("disabled")).toBe(false));
  });

  it("paginates replies within their root instead of mixing them into root comments", async () => {
    const later = { ...reply, id: "reply-2", sanitizedBody: "A later reply" };
    mocks.request.mockImplementation((url: string) => Promise.resolve(url.includes("parentId=") ? { comments: [url.includes("cursor=") ? later : reply], nextCursor: url.includes("cursor=") ? null : "reply/cursor" } : { comments: [comment], nextCursor: null }));
    render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    fireEvent.click(screen.getByRole("button", { name: "View replies (1)" })); await screen.findByText(reply.sanitizedBody);
    fireEvent.click(screen.getByRole("button", { name: "Load more replies" })); await screen.findByText(later.sanitizedBody);
    expect(mocks.request).toHaveBeenCalledWith("/api/circle-posts/post-1/comments?limit=20&parentId=comment-1&cursor=reply%2Fcursor", expect.anything());
    expect(screen.queryByRole("button", { name: "Load more replies" })).toBeNull();
  });

  it("merges a delayed helpful response with an already saved post and a newly confirmed comment", async () => {
    const helpfulRequest = deferred(); const changed = vi.fn(); let submitted = false;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith("/reaction")) return helpfulRequest.promise;
      if (url.endsWith("/save")) return Promise.resolve({ saved: true });
      if (options?.method === "POST") { submitted = true; return Promise.resolve({ comment }); }
      return Promise.resolve({ comments: submitted ? [comment] : [], nextCursor: null });
    });
    function Host() {
      const [current, setCurrent] = React.useState(post);
      return <CirclePostList posts={[current]} joined onPostChanged={(next) => { changed(next); setCurrent(next); }} onCommentAdded={() => setCurrent((value) => ({ ...value, _count: { comments: value._count.comments + 1 } }))} />;
    }
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Helpful" }));
    fireEvent.click(screen.getByRole("button", { name: "Save post" })); await screen.findByRole("button", { name: "Saved post" });
    await comments();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: comment.sanitizedBody } });
    fireEvent.click(screen.getByRole("button", { name: "Post comment" })); await screen.findByText("1 comment");
    await act(async () => helpfulRequest.resolve({ reaction: { count: 1, active: true } }));
    expect(screen.getByRole("button", { name: "Saved post" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByRole("button", { name: "Helpful" })[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("1 comment")).toBeDefined();
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ saved: true, reaction: { count: 1, active: true }, _count: { comments: 1 } }));
  });

  it("merges a delayed comment reaction without restoring text from before a confirmed edit", async () => {
    const helpfulRequest = deferred();
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith("/reaction")) return helpfulRequest.promise;
      if (options?.method === "PATCH") return Promise.resolve({ comment: { ...comment, sanitizedBody: "Corrected customer interview advice", editedAt: "2026-10-01T11:00:00Z" } });
      return Promise.resolve({ comments: [comment], nextCursor: null });
    });
    const view = render(<CirclePostList posts={[post]} joined />); await comments(); await screen.findByText(comment.sanitizedBody);
    const row = view.container.querySelector('[data-comment-id="comment-1"]') as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Helpful" }));
    fireEvent.click(within(row).getByLabelText("Comment actions")); fireEvent.click(within(row).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(screen.getByLabelText("Comment text"), { target: { value: "Corrected customer interview advice" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" })); await screen.findByText("Corrected customer interview advice");
    await act(async () => helpfulRequest.resolve({ reaction: { count: 1, active: true } }));
    expect(within(row).getByText("Corrected customer interview advice")).toBeDefined();
    expect(within(row).queryByText(comment.sanitizedBody)).toBeNull();
    expect(within(row).getByRole("button", { name: "Helpful" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(row).getByText(/Edited/)).toBeDefined();
  });

  it("dismisses a confirmed update notice after a short interval", async () => {
    vi.useFakeTimers(); mocks.request.mockResolvedValue({ post: { ...post, isPinned: true } });
    render(<CirclePostList posts={[post]} joined />);
    postMenu(); await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pin post" })));
    expect(screen.getByText("Post updated.")).toBeDefined();
    act(() => vi.advanceTimersByTime(3500));
    expect(screen.queryByText("Post updated.")).toBeNull();
    expect(screen.getByText("Pinned")).toBeDefined();
  });
});
