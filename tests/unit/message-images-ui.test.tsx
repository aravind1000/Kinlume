// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { MessagesWorkspace } from "@/components/nexus/messages-workspace";

const attachment = {
  id: "media-1",
  url: "/api/media/media-1",
  mimeType: "image/webp",
  fileName: "shared-image.webp",
  sizeBytes: 1_024,
  width: 640,
  height: 480,
  altText: "A whiteboard architecture sketch",
  position: 0,
} as const;

const conversations = ["One", "Two"].map((label, index) => ({
  id: `chat-${index + 1}`,
  kind: "DIRECT",
  participants: [
    { user: { id: "me", profile: { firstName: "My", lastName: "Account" } } },
    { user: { id: `peer-${index + 1}`, profile: { firstName: "Peer", lastName: label } } },
  ],
}));

class MockXMLHttpRequest {
  static instances: MockXMLHttpRequest[] = [];
  method = "";
  url = "";
  status = 0;
  response: unknown = null;
  responseType = "";
  withCredentials = false;
  body: Document | XMLHttpRequestBodyInit | null = null;
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  timeout = 0;

  constructor() { MockXMLHttpRequest.instances.push(this); }
  open(method: string, url: string) { this.method = method; this.url = url; }
  send(body: Document | XMLHttpRequestBodyInit | null) { this.body = body; }
  abort() { this.onabort?.(); }
}

describe("private conversation images", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockXMLHttpRequest.instances = [];
    vi.stubGlobal("XMLHttpRequest", MockXMLHttpRequest);
    vi.stubGlobal("URL", class extends globalThis.URL {
      static override createObjectURL = vi.fn(() => "blob:local-preview");
      static override revokeObjectURL = vi.fn();
    });
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/me") return { user: { id: "me" } };
      if (url === "/api/conversations") return { conversations };
      if (url === "/api/anonymous-introductions") return { introductions: [] };
      if (url.startsWith("/api/conversations/chat-1/messages?")) return {
        messages: [{ id: "image-message", body: "Architecture notes", senderId: "me", createdAt: "2030-01-01T10:00:00Z", type: "IMAGE", attachments: [attachment] }],
        nextCursor: null,
      };
      if (url.startsWith("/api/conversations/chat-2/messages?")) return { messages: [], nextCursor: null };
      if (url === "/api/conversations/chat-1/messages" && init?.method === "POST") {
        const input = JSON.parse(String(init.body)) as { body: string; attachments: Array<{ id: string; altText: string }> };
        return {
          message: {
            id: "sent-image",
            body: input.body,
            senderId: "me",
            createdAt: "2030-01-01T11:00:00Z",
            type: "IMAGE",
            attachments: [{ ...attachment, id: input.attachments[0]!.id, url: `/api/media/${input.attachments[0]!.id}`, altText: input.attachments[0]!.altText }],
          },
        };
      }
      return {};
    });
  });

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("keeps the empty composer compact and exposes every attachment limit on demand", async () => {
    const { container } = render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Architecture notes");
    const disclosure = container.querySelector<HTMLDetailsElement>(".composer-file-help")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelector("summary")?.textContent).toContain("0/4 files");
    expect(disclosure.querySelector("summary")?.textContent).not.toContain("MiB");
    fireEvent.click(screen.getByLabelText("Attachment file limits"));
    expect(disclosure.open).toBe(true);
    for (const limit of ["8 MiB", "PDF: 10 MiB", "audio: 15 MiB", "video: 25 MiB"]) {
      expect(disclosure.querySelector("p")?.textContent).toContain(limit);
    }
    fireEvent.click(screen.getByLabelText("Attachment file limits"));
    expect(disclosure.open).toBe(false);
  });

  it("renders revocable images directly and exposes caption edit/delete actions", async () => {
    const { container } = render(<MessagesWorkspace initialConversationId="chat-1" />);
    const image = await screen.findByRole("img", { name: "A whiteboard architecture sketch" });
    expect(image.getAttribute("src")).toBe("/api/media/media-1");
    expect(image.getAttribute("src")).not.toContain("/_next/image");
    expect(container.querySelectorAll('img[src*="/_next/image"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Message actions" }));
    expect(screen.getByRole("menuitem", { name: "Edit message" })).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete message" }));
    expect(document.querySelector(".message-delete-preview")?.textContent).toBe("Architecture notes");
    expect(document.querySelectorAll(".messages-page [style], .resource-dialog [style]")).toHaveLength(0);
  });

  it("uploads with progress and sends an image-only message with accessible alt text", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Architecture notes");
    const chooser = screen.getByLabelText("Add private attachments") as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], "design.png", { type: "image/png" });
    fireEvent.change(chooser, { target: { files: [file] } });
    const request = MockXMLHttpRequest.instances[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("/api/conversations/chat-1/attachments");
    expect(request.withCredentials).toBe(true);
    await act(async () => {
      request.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 } as ProgressEvent);
    });
    expect(screen.getByText("50% uploaded")).toBeDefined();
    const progress = screen.getByRole("progressbar", { name: "design.png upload progress" }) as HTMLProgressElement;
    expect(progress.value).toBe(50);
    expect(progress.max).toBe(100);
    expect(progress.hasAttribute("style")).toBe(false);
    await act(async () => {
      request.status = 201;
      request.response = { data: { attachment: { ...attachment, previewUrl: "/api/media/staged-1", id: "staged-1", expiresAt: "2030-01-01T12:00:00Z" } } };
      request.onload?.();
    });
    fireEvent.change(screen.getByLabelText("Image description"), { target: { value: "A product flow diagram" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByRole("img", { name: "A product flow diagram" });
    const sendCall = mocks.request.mock.calls.find(([url, init]) => url === "/api/conversations/chat-1/messages" && init?.method === "POST");
    expect(JSON.parse(String(sendCall?.[1]?.body))).toMatchObject({ body: "", attachments: [{ id: "staged-1", altText: "A product flow diagram" }] });
  });

  it("abandons a staged image when the user switches conversations", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Architecture notes");
    fireEvent.change(screen.getByLabelText("Add private attachments"), { target: { files: [new File(["x"], "design.webp", { type: "image/webp" })] } });
    const request = MockXMLHttpRequest.instances[0]!;
    await act(async () => {
      request.status = 201;
      request.response = { data: { attachment: { ...attachment, previewUrl: "/api/media/staged-2", id: "staged-2", expiresAt: "2030-01-01T12:00:00Z" } } };
      request.onload?.();
    });
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(
      "/api/conversations/chat-1/attachments/staged-2",
      expect.objectContaining({ method: "DELETE" }),
    ));
    expect(screen.queryByLabelText("Image description")).toBeNull();
  });

  it("uploads a private PDF without a public preview and sends its attachment reference", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />); await screen.findByText("Architecture notes");
    fireEvent.change(screen.getByLabelText("Add private attachments"), { target: { files: [new File(["%PDF-1.7"], "Brief.pdf", { type: "application/pdf" })] } });
    expect(screen.getByText("Brief.pdf")).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Preview of Brief.pdf" })).toBeNull();
    const request = MockXMLHttpRequest.instances[0]!;
    await act(async () => {
      request.status = 201; request.response = { data: { attachment: { id: "staged-pdf", previewUrl: "/api/media/staged-pdf", mimeType: "application/pdf", fileName: "Brief.pdf", sizeBytes: 1024, width: null, height: null, expiresAt: "2030-01-01T12:00:00Z" } } }; request.onload?.();
    });
    fireEvent.change(screen.getByLabelText("Attachment description"), { target: { value: "Project requirements" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-1/messages", expect.objectContaining({ body: expect.stringContaining('"id":"staged-pdf"') })));
  });

  it("keeps drafts and offers retry on upload timeout instead of sending an incomplete file", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />); await screen.findByText("Architecture notes");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Keep my draft" } });
    fireEvent.change(screen.getByLabelText("Add private attachments"), { target: { files: [new File(["x"], "Audio.mp3", { type: "audio/mpeg" })] } });
    const request = MockXMLHttpRequest.instances[0]!; expect(request.timeout).toBe(60_000);
    await act(async () => request.ontimeout?.());
    expect(await screen.findByRole("button", { name: "Retry upload" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("Keep my draft");
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("rejects a cross-origin staged-media response and never enables sending it", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />); await screen.findByText("Architecture notes");
    fireEvent.change(screen.getByLabelText("Add private attachments"), { target: { files: [new File(["x"], "Video.mp4", { type: "video/mp4" })] } });
    const request = MockXMLHttpRequest.instances[0]!;
    await act(async () => { request.status = 201; request.response = { data: { attachment: { id: "staged-video", previewUrl: "https://external.test/video.mp4", mimeType: "video/mp4", fileName: "Video.mp4", sizeBytes: 10, width: null, height: null, expiresAt: "2030-01-01T12:00:00Z" } } }; request.onload?.(); });
    expect(await screen.findByRole("button", { name: "Retry upload" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[src*="external.test"]')).toBeNull();
  });
});
