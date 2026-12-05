// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedImageDto } from "@/domain/feed-images";
import type { SignalComment, SignalPost } from "@/domain/feed";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/link", () => ({ default: ({ children, onClick, ...props }: React.ComponentProps<"a">) => <a {...props} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a> }));

import { FeedComposer, SignalHelpDialog } from "@/components/nexus/feed-composer";
import { FeedPostCard } from "@/components/nexus/feed-post";
import { FeedComments } from "@/components/nexus/feed-comments";
import { FeedExperience } from "@/components/nexus/feed-experience";
import { FeedLink } from "@/components/nexus/feed-ui";
import { FeedPhotos } from "@/components/nexus/feed-photos";
import { feedImageUploadSchema, signalPostSchema, validated } from "@/components/nexus/feed-data";

const photo: FeedImageDto = { id: "photo-1", url: "/api/feed/images/photo-1", width: 320, height: 200, mimeType: "image/webp", sizeBytes: 4096, altText: "Architecture diagram", position: 0 };
const author = { id: "author-1", profile: { firstName: "Maya", lastName: "Shah", headline: "Building learning tools", avatarUrl: null } };
function signal(overrides: Partial<SignalPost> = {}): SignalPost {
  return { id: "signal-1", kind: "QUESTION", sanitizedBody: "How can a learning platform help new engineers find useful mentors?", topics: ["learning"], linkUrl: null,
    visibility: "PUBLIC", createdAt: "2026-10-03T12:00:00.000Z", editedAt: null, isResolved: false, commentsLocked: false, author,
    viewer: { canEdit: false, canDelete: false, canComment: true, canReact: true, canReport: true, canRepost: true, canHelp: true, connectionStatus: "NONE" },
    reaction: { count: 0, active: false }, saved: false, images: [], _count: { comments: 0, reposts: 0 }, ...overrides };
}
function comment(overrides: Partial<SignalComment> = {}): SignalComment {
  return { id: "comment-1", postId: "signal-1", parentId: null, sanitizedBody: "Try a small, scoped introduction with a concrete question.", createdAt: "2026-10-03T12:05:00.000Z", editedAt: null, author,
    viewer: { canEdit: false, canDelete: false, canComment: true, canReact: true, canReport: true }, reaction: { count: 0, active: false }, _count: { replies: 0 }, ...overrides };
}
function composer(post?: SignalPost) {
  const onSaved = vi.fn(); const onClose = vi.fn();
  const view = render(<FeedComposer post={post} author={author} onClose={onClose} onSaved={onSaved} />);
  return { ...view, onSaved, onClose };
}
function stageResponse(id = photo.id) { return { image: { ...photo, id, url: `/api/feed/images/${id}`, expiresAt: "2026-10-03T12:30:00.000Z" } }; }
function choosePhotos(files: File[] = [new File(["synthetic"], "diagram.png", { type: "image/png" })]) {
  fireEvent.change(screen.getByLabelText("Attach photos"), { target: { files } });
}
function submitComposer() { fireEvent.submit(screen.getByRole("textbox", { name: "Post text" }).closest("form")!); }

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Feed response and safe presentation boundaries", () => {
  it("validates required server capabilities, counts and images instead of accepting partial success", () => {
    expect(validated(signalPostSchema, signal()).id).toBe("signal-1");
    for (const invalid of [
      { ...signal(), viewer: {} }, { ...signal(), reaction: { count: -1, active: false } },
      { ...signal(), images: [{ ...photo, url: "https://untrusted.example/private-photo" }] },
      { ...signal(), images: [{ ...photo, width: 5000 }] }, { ...signal(), createdAt: "yesterday" },
    ]) expect(() => validated(signalPostSchema, invalid)).toThrow("unconfirmed");
    expect(() => validated(feedImageUploadSchema, { image: { ...photo, expiresAt: "not a date" } })).toThrow();
  });

  it.each(["javascript:alert(1)", "data:text/html,test", "https://user:password@example.org", "/relative", "not a link"])("never renders unsafe resource URL %s", (value) => {
    const view = render(<FeedLink value={value} />);
    expect(view.container.querySelector("a")).toBeNull();
  });

  it("opens valid links safely without fetching a third-party preview", () => {
    render(<FeedLink value="https://example.org/learning" />);
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("https://example.org/learning");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens accessible photo details and shows an unavailable state on failed media access", () => {
    render(<FeedPhotos images={[photo]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open photo 1" }));
    const dialog = screen.getByRole("dialog", { name: "Photo 1 of 1" });
    const image = within(dialog).getByRole("img", { name: "Architecture diagram" });
    expect(image.getAttribute("src")).toBe(photo.url);
    fireEvent.error(image);
    expect(within(dialog).getByText("Photo unavailable")).toBeTruthy();
  });
});

describe("Signal draft and photo composition", () => {
  it("retains draft text and audience after an unconfirmed post response", async () => {
    const view = composer();
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "Looking for thoughtful feedback on a learning project." } });
    fireEvent.change(screen.getByLabelText("Who can see it?"), { target: { value: "CONNECTIONS_ONLY" } });
    submitComposer();
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Your post could not be confirmed. Your draft is still here.");
    expect((screen.getByRole("textbox", { name: "Post text" }) as HTMLTextAreaElement).value).toContain("thoughtful feedback");
    expect((screen.getByLabelText("Who can see it?") as HTMLSelectElement).value).toBe("CONNECTIONS_ONLY");
    expect(view.onSaved).not.toHaveBeenCalled(); expect(view.onClose).not.toHaveBeenCalled();
  });

  it("does not treat another post's edit response as confirmation", async () => {
    mocks.request.mockResolvedValue({ post: signal({ id: "different-post" }) });
    const view = composer(signal());
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "My careful edit must remain available until confirmed." } });
    submitComposer();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(false));
    expect(view.onSaved).not.toHaveBeenCalled(); expect(view.onClose).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Post text" }) as HTMLTextAreaElement).value).toContain("careful edit");
  });

  it("sends the selected private audience with useful content and no invented images", async () => {
    mocks.request.mockResolvedValue({ post: signal({ visibility: "PRIVATE" }) });
    const view = composer();
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "  A quiet note about my next project.  " } });
    fireEvent.change(screen.getByLabelText("Who can see it?"), { target: { value: "PRIVATE" } });
    expect(screen.getByText("Only you can read this signal. It will appear in My posts.")).toBeTruthy();
    submitComposer();
    await waitFor(() => expect(view.onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body)).toMatchObject({ visibility: "PRIVATE", body: "A quiet note about my next project.", images: [] });
  });

  it("rejects more than four files and invalid MIME before sending an upload", async () => {
    composer();
    choosePhotos(Array.from({ length: 5 }, () => new File(["synthetic"], "photo.png", { type: "image/png" })));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "You can attach up to four photos to a signal.");
    choosePhotos([new File(["<svg/>"], "unsafe.svg", { type: "image/svg+xml" })]);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Choose JPEG, PNG, or WebP photos up to 8 MiB each.");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("stages photos, preserves a failed partial batch, and abandons them on unmount", async () => {
    mocks.request.mockResolvedValueOnce(stageResponse()).mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ removed: true });
    const view = composer();
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "A project draft with diagrams." } });
    choosePhotos([new File(["one"], "one.png", { type: "image/png" }), new File(["two"], "two.png", { type: "image/png" })]);
    expect(await screen.findByLabelText("Description for photo 1")).toBeTruthy();
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This photo couldn't be uploaded. Your draft is still here.");
    expect((screen.getByRole("textbox", { name: "Post text" }) as HTMLTextAreaElement).value).toContain("draft with diagrams");
    view.unmount();
    expect(mocks.request).toHaveBeenLastCalledWith(photo.url, { method: "DELETE" });
  });

  it("removes staged photos with server cleanup but never abandons an existing attached photo", async () => {
    mocks.request.mockResolvedValue(stageResponse());
    const first = composer(); choosePhotos();
    fireEvent.click(await screen.findByRole("button", { name: "Remove photo 1" }));
    expect(mocks.request).toHaveBeenLastCalledWith(photo.url, { method: "DELETE" });
    first.unmount(); mocks.request.mockClear();
    const second = composer(signal({ images: [photo] }));
    fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
    second.unmount();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("publishes photo ids and alt descriptions then keeps attached photos out of abandon cleanup", async () => {
    mocks.request.mockResolvedValueOnce(stageResponse()).mockResolvedValueOnce({ post: signal({ images: [photo] }) });
    const view = composer(); choosePhotos();
    fireEvent.change(await screen.findByLabelText("Description for photo 1"), { target: { value: "Service boundary diagram" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "A useful architecture question." } });
    submitComposer();
    await waitFor(() => expect(view.onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body).images).toEqual([{ id: photo.id, altText: "Service boundary diagram" }]);
    view.unmount();
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  });

  it("aborts an in-flight upload on unmount and ignores late upload completion", async () => {
    let resolve!: (value: unknown) => void;
    mocks.request.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const view = composer(); choosePhotos();
    const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal;
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => resolve(stageResponse()));
    expect(view.onSaved).not.toHaveBeenCalled(); expect(view.onClose).not.toHaveBeenCalled();
  });

  it("lets users cancel an in-flight photo batch without losing the draft or earlier photos", async () => {
    let finishLate!: (value: unknown) => void;
    mocks.request.mockResolvedValueOnce(stageResponse()).mockImplementationOnce(() => new Promise((done) => { finishLate = done; })).mockResolvedValue({ removed: true });
    composer();
    fireEvent.change(screen.getByRole("textbox", { name: "Post text" }), { target: { value: "A useful draft that should survive cancellation." } });
    choosePhotos([new File(["one"], "one.png", { type: "image/png" }), new File(["two"], "two.png", { type: "image/png" })]);
    await screen.findByLabelText("Description for photo 1");
    const uploadSignal = mocks.request.mock.calls[1]![1].signal as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: "Cancel upload" }));
    expect(uploadSignal.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
    expect((screen.getByRole("textbox", { name: "Post text" }) as HTMLTextAreaElement).value).toContain("survive cancellation");
    await act(async () => finishLate(stageResponse("late-photo")));
    expect(screen.getByLabelText("Description for photo 1")).toBeTruthy();
    expect(screen.queryByLabelText("Description for photo 2")).toBeNull();
  });
});

describe("Useful connection requests and reporting", () => {
  it("opens help without sending unsolicited connection requests", async () => {
    render(<FeedPostCard post={signal()} onChange={vi.fn()} onCreated={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "I can help" }));
    const dialog = screen.getByRole("dialog", { name: "Offer something useful" });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Send connection request" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "I can review your first product flow and offer engineering feedback." } });
    mocks.request.mockResolvedValue({ request: { id: "request-1", senderId: "viewer", receiverId: author.id, status: "PENDING", relationshipType: "COLLABORATION" } });
    fireEvent.submit(within(dialog).getByRole("textbox").closest("form")!);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/connections", expect.objectContaining({ method: "POST" })));
    const [, init] = mocks.request.mock.calls.find(([path]) => path === "/api/connections")!;
    expect(JSON.parse(init.body)).toMatchObject({ receiverId: author.id, relationshipType: "COLLABORATION", reason: expect.stringContaining("engineering feedback") });
  });

  it("keeps help draft on a receipt addressed to another person", async () => {
    mocks.request.mockResolvedValue({ request: { id: "request-1", receiverId: "different-author", senderId: "viewer", status: "PENDING", relationshipType: "COLLABORATION" } });
    const onSent = vi.fn();
    render(<SignalHelpDialog post={signal()} onClose={vi.fn()} onSent={onSent} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "I can offer a thoughtful review of your prototype." } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByRole("button", { name: "Send connection request" }).hasAttribute("disabled")).toBe(false));
    expect(onSent).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toContain("thoughtful review");
  });

  it("reports the exact post instead of substituting a user report", async () => {
    render(<FeedPostCard post={signal()} onChange={vi.fn()} onCreated={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Post actions" }));
    expect((await screen.findByRole("menuitem", { name: "Report post" })).getAttribute("href")).toBe("/report?post=signal-1");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("reports a comment's exact id and preserves a failed comment draft", async () => {
    mocks.request.mockImplementation(async (_path: string, init?: RequestInit) => init?.method === "POST" ? {} : { comments: [comment()], nextCursor: null });
    render(<FeedComments postId="signal-1" canComment onCountChange={vi.fn()} onDenied={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Comment actions" }));
    expect((await screen.findByRole("menuitem", { name: "Report comment" })).getAttribute("href")).toBe("/report?postComment=comment-1");
    fireEvent.keyDown(window, { key: "Escape" });
    const input = screen.getByRole("textbox", { name: "Write a comment" });
    fireEvent.change(input, { target: { value: "A concrete recommendation worth keeping if the server fails." } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Your comment could not be confirmed. Your draft is still here.");
    expect((input as HTMLTextAreaElement).value).toContain("worth keeping");
  });
});

describe("Feed route loading", () => {
  it("shows honest retry state for malformed API data instead of rendering fabricated posts", async () => {
    mocks.request.mockImplementation(async (path: string) => path === "/api/me" ? { user: author } : { posts: [{ id: "unconfirmed" }], nextCursor: null });
    render(<FeedExperience />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The feed couldn't be loaded. Please try again.");
    expect(screen.queryByRole("button", { name: "Like post" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("never renders a mismatched detail response under another signal URL", async () => {
    mocks.request.mockImplementation(async (path: string) => path === "/api/me" ? { user: author } : { post: signal({ id: "other-signal" }) });
    render(<FeedExperience postId="requested-signal" />);
    await screen.findByRole("alert");
    expect(screen.queryByText(signal().sanitizedBody)).toBeNull();
    expect(screen.queryByRole("button", { name: "Like post" })).toBeNull();
  });
});
