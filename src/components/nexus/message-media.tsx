"use client";

import { useState } from "react";
import { Check, CheckCheck, CircleUserRound, Download, FileText, Music2, Video } from "lucide-react";
import type { ChatAttachment, ChatMessage, ConversationSummary } from "./types";
import { attachmentSize } from "./message-media-data";
import { Button } from "./ui";

type ReceiptConversation = Pick<ConversationSummary, "kind" | "name" | "avatarUrl" | "anonymousOrigin" | "identityHidden">;

export function MessageReceipt({ message, conversation }: { message: ChatMessage; conversation?: ReceiptConversation }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  if (!message.mine) return null;
  const hidden = conversation?.anonymousOrigin === true && conversation.identityHidden !== false;
  const state = !hidden && message.readAt ? "Read" : !hidden && message.deliveredAt ? "Delivered" : "Sent";
  // Group receipts are aggregate timestamps, not proof of which member read it.
  // Only an authorized direct conversation supplies a recipient identity.
  const recipient = !hidden && conversation?.kind === "DIRECT" ? conversation : null;
  const photo = recipient?.avatarUrl;
  const safePhoto = photo && /^(?:\/(?!\/)|https:\/\/)/i.test(photo) && !/[\\\u0000-\u0020]/.test(photo) && photo !== failedPhoto ? photo : null;
  const title = state === "Read" ? recipient ? `Read by ${recipient.name}` : "Read receipts are enabled" : state === "Delivered" ? "Received by a participant's device" : "Saved by Kinlume";
  return <span className={`message-delivery${state === "Read" ? " read" : ""}`} role="img" aria-label={state} title={title}>
    {state === "Read" ? safePhoto ? (
      // Authenticated profile photos must not be routed through a public optimizer.
      // eslint-disable-next-line @next/next/no-img-element
      <img className="message-read-avatar" src={safePhoto} width={18} height={18} alt="" aria-hidden="true" referrerPolicy="no-referrer" decoding="async" onError={() => setFailedPhoto(safePhoto)} />
    ) : <CircleUserRound size={18} aria-hidden="true" /> : state === "Delivered" ? <CheckCheck size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
  </span>;
}

export function PrivateMessageMedia({ attachment }: { attachment: ChatAttachment }) {
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const source = `${attachment.url}${revision ? `?retry=${revision}` : ""}`;
  const retry = <Button size="sm" variant="quiet" onClick={() => { setFailed(false); setRevision((value) => value + 1); }}>Retry</Button>;
  if (attachment.mimeType === "image/webp") {
    if (failed) return <div className="private-image-error" role="status"><span>This private image is no longer available.</span>{retry}</div>;
    // Authenticated revocable media must bypass the public image optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    return <img key={revision} className="message-private-image" src={source} alt={attachment.altText} width={attachment.width ?? undefined} height={attachment.height ?? undefined} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
  }
  const audio = attachment.mimeType.startsWith("audio/");
  const video = attachment.mimeType.startsWith("video/");
  const Icon = audio ? Music2 : video ? Video : FileText;
  return <div className="message-file-card">
    <div className="message-file-title"><Icon size={20} aria-hidden="true" /><div><strong>{attachment.fileName}</strong><small>{audio ? "Audio" : video ? "Video" : "PDF document"} · {attachmentSize(attachment.sizeBytes)}</small></div></div>
    {failed ? <div className="private-image-error" role="status"><span>This attachment could not be played. Retry, or download it to open on your device.</span>{retry}</div> : audio ? <audio key={revision} controls preload="metadata" src={source} aria-label={`Play ${attachment.fileName}`} onError={() => setFailed(true)} /> : video ? <video key={revision} controls playsInline preload="metadata" src={source} aria-label={`Play ${attachment.fileName}`} onError={() => setFailed(true)} /> : null}
    {attachment.altText ? <p>{attachment.altText}</p> : null}
    <a className="message-file-download" href={attachment.url} download={attachment.fileName}><Download size={14} aria-hidden="true" /> Download {audio ? "audio" : video ? "video" : "PDF"}</a>
  </div>;
}
