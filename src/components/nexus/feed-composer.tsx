"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, ImagePlus, Link2, LoaderCircle, Send, ShieldCheck, X } from "lucide-react";
import { SIGNAL_KINDS, type SignalPost, type SignalKind, type SignalVisibility } from "@/domain/feed";
import type { FeedImageDto } from "@/domain/feed-images";
import { apiRequest } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import { feedImageUploadSchema, signalConnectionReceiptSchema, signalReceiptSchema, validated } from "./feed-data";
import { FeedPhoto } from "./feed-photos";
import { FeedAuthor, feedError, signalLabels } from "./feed-ui";
import styles from "./feed.module.css";

export function FeedComposer({ initialKind = "UPDATE", post, author, onClose, onSaved }: {
  initialKind?: SignalKind; post?: SignalPost; author: SignalPost["author"] | null; onClose: () => void; onSaved: (post: SignalPost) => void;
}) {
  const [kind, setKind] = useState<SignalKind>(post?.kind ?? initialKind);
  const [body, setBody] = useState(post?.sanitizedBody ?? "");
  const [topics, setTopics] = useState(post?.topics.join(", ") ?? "");
  const [link, setLink] = useState(post?.linkUrl ?? "");
  const [showLink, setShowLink] = useState(Boolean(post?.linkUrl));
  const [visibility, setVisibility] = useState<SignalVisibility>(post?.visibility ?? "PUBLIC");
  const [busy, setBusy] = useState(false);
  const [images, setImages] = useState<FeedImageDto[]>(post?.images ?? []);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const staged = useRef(new Set<string>());
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const pending = staged.current;
    return () => { active.current?.abort(); upload.current?.abort(); for (const id of pending) void apiRequest(`/api/feed/images/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => { /* Abandoned staged photos also expire server-side. */ }); };
  }, []);
  const tags = [...new Set(topics.split(",").map((tag) => tag.trim()).filter(Boolean))];
  const valid = body.trim().length > 0 && body.length <= 5000 && tags.length <= 5 && tags.every((tag) => tag.length <= 40);
  async function uploadPhotos(files: File[]) {
    if (upload.current || active.current || !files.length) return;
    if (files.length + images.length > 4) { setError("You can attach up to four photos to a signal."); return; }
    if (files.some((file) => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024)) { setError("Choose JPEG, PNG, or WebP photos up to 8 MiB each."); return; }
    const controller = new AbortController(); upload.current = controller; setUploading(true); setError("");
    try {
      for (const file of files) {
        const form = new FormData(); form.set("file", file);
        const result = validated(feedImageUploadSchema, await apiRequest<unknown>("/api/feed/images", { method: "POST", body: form, signal: controller.signal }));
        if (controller.signal.aborted) return;
        staged.current.add(result.image.id);
        setImages((previous) => [...previous, { ...result.image, position: previous.length }]);
      }
    } catch (value) { if (!controller.signal.aborted) setError(feedError(value, "This photo couldn't be uploaded. Your draft is still here.")); }
    finally { if (!controller.signal.aborted) setUploading(false); if (upload.current === controller) upload.current = null; }
  }
  function removePhoto(id: string) {
    setImages((previous) => previous.filter((image) => image.id !== id));
    if (staged.current.delete(id)) void apiRequest(`/api/feed/images/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => { /* The staged-photo expiry handles an offline cleanup. */ });
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (active.current || upload.current || !valid) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setError("");
    try {
      const result = validated(signalReceiptSchema, await apiRequest<unknown>(post ? `/api/posts/${encodeURIComponent(post.id)}` : "/api/posts", { method: post ? "PATCH" : "POST", signal: controller.signal,
        body: JSON.stringify(post?.original ? { body: body.trim() } : { kind, body: body.trim(), topics: tags, linkUrl: link.trim() || null, visibility, images: images.map(({ id, altText }) => ({ id, altText })) }) }));
      if (post && result.post.id !== post.id) throw new Error("Unconfirmed post association");
      if (!controller.signal.aborted) { staged.current.clear(); onSaved(result.post); onClose(); }
    } catch (value) { if (!controller.signal.aborted) setError(feedError(value, "Your post could not be confirmed. Your draft is still here.")); }
    finally { if (!controller.signal.aborted) setBusy(false); if (active.current === controller) active.current = null; }
  }
  return <ResourceDialog title={post ? "Edit your signal" : "Share a signal"} description="A little context can bring the right person into your world." busy={busy || uploading} onClose={onClose}>
    <form className={`resource-form ${styles.composerForm}`} onSubmit={submit}>
      {author ? <FeedAuthor author={author} /> : null}
      <div className={styles.formPair}><label><span>What are you sharing?</span><select value={kind} disabled={busy || Boolean(post?.original)} onChange={(event) => setKind(event.target.value as SignalKind)}>{SIGNAL_KINDS.map((value) => <option key={value} value={value}>{signalLabels[value].label}</option>)}</select></label>
        <label><span>Who can see it?</span><select value={visibility} disabled={busy || Boolean(post?.original)} onChange={(event) => setVisibility(event.target.value as SignalVisibility)}><option value="PUBLIC">Everyone on Kinlume</option><option value="CONNECTIONS_ONLY">My connections</option><option value="PRIVATE">Only me</option></select></label></div>
      <label><span>Post text</span><textarea value={body} disabled={busy} onChange={(event) => setBody(event.target.value)} placeholder={signalLabels[kind].prompt} maxLength={5000} required rows={5} aria-describedby="signal-composer-hint" /></label>
      <div className={styles.fieldHint} id="signal-composer-hint"><span>{signalLabels[kind].hint}</span><span>{body.length.toLocaleString("en")}/5,000</span></div>
      {!post?.original ? <section className={styles.photoEditor} aria-label="Post photos">
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Attach photos" disabled={busy || uploading || images.length >= 4} onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void uploadPhotos(files); }} />
        <div className={styles.photoEditorHeading}><button className={styles.textButton} type="button" disabled={busy || uploading || images.length >= 4} onClick={() => fileInput.current?.click()}><ImagePlus size={17} />{uploading ? "Uploading photos…" : "Add photos"}</button><small>{images.length}/4 · JPEG, PNG, WebP · 8 MiB each</small></div>
        {images.length ? <div className={styles.photoPreviews}>{images.map((image, index) => <div key={image.id}><div className={styles.photoPreview}><FeedPhoto image={image} /><button type="button" aria-label={`Remove photo ${index + 1}`} disabled={busy || uploading} onClick={() => removePhoto(image.id)}><X size={16} /></button></div><label><span>Description for photo {index + 1}</span><input value={image.altText} maxLength={500} disabled={busy} placeholder="Describe the photo for accessibility" onChange={(event) => setImages((previous) => previous.map((item) => item.id === image.id ? { ...item, altText: event.target.value } : item))} /></label></div>)}</div> : null}
        {uploading ? <div className={styles.photoEditorHeading}><span role="status" className={styles.privacyNote}><LoaderCircle size={14} className={styles.spin} />Securing your photos before publishing.</span><button type="button" className={styles.textButton} onClick={() => { upload.current?.abort(); upload.current = null; setUploading(false); }}>Cancel upload</button></div> : null}
      </section> : null}
      <label><span>Topics <small>optional</small></span><input value={topics} disabled={busy || Boolean(post?.original)} onChange={(event) => setTopics(event.target.value)} maxLength={208} placeholder="Design, climate, learning…" aria-describedby="signal-topics-hint" /><small id="signal-topics-hint">Up to 5 topics, separated by commas. Maximum 40 characters each.</small></label>
      {tags.length > 5 || tags.some((tag) => tag.length > 40) ? <p className={styles.error} role="alert">Use up to 5 topics of 40 characters or fewer.</p> : null}
      {showLink ? <label><span>Resource link <small>optional</small></span><input type="url" value={link} disabled={busy || Boolean(post?.original)} onChange={(event) => setLink(event.target.value)} maxLength={2000} placeholder="https://…" /><small>Only the link is shared. Kinlume won&apos;t fetch the website or publish a preview of private content.</small></label> : <button className={styles.textButton} type="button" disabled={Boolean(post?.original)} onClick={() => setShowLink(true)}><Link2 size={16} aria-hidden="true" />Add a link</button>}
      <p className={styles.privacyNote}><ShieldCheck size={15} aria-hidden="true" />{visibility === "PUBLIC" ? "Public signals can be reposted. Your profile's field privacy still applies." : visibility === "CONNECTIONS_ONLY" ? "Only active connections can read this. It cannot be reposted." : "Only you can read this signal. It will appear in My posts."}</p>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      <footer><Button type="button" variant="quiet" disabled={busy || uploading} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || uploading || !valid}>{busy ? <><LoaderCircle size={16} className={styles.spin} />Publishing…</> : <>{post ? "Save changes" : "Publish signal"}<Send size={15} aria-hidden="true" /></>}</Button></footer>
    </form>
  </ResourceDialog>;
}

export function SignalHelpDialog({ post, onClose, onSent }: { post: SignalPost; onClose: () => void; onSent: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (request.current || message.trim().length < 10) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try {
      const response = validated(signalConnectionReceiptSchema, await apiRequest<unknown>("/api/connections", { method: "POST", signal: controller.signal, body: JSON.stringify({ receiverId: post.author.id, relationshipType: "COLLABORATION", reason: message.trim(), commonGround: `A Kinlume signal: ${post.sanitizedBody.slice(0, 350)}`, message: `I'm reaching out about /feed/${post.id}.` }) }));
      if (response.request.receiverId !== post.author.id || response.request.senderId === post.author.id) throw new Error("Unconfirmed request association");
      if (!controller.signal.aborted) onSent();
    } catch (value) { if (!controller.signal.aborted) setError(feedError(value, "The request could not be confirmed. Please check Connections before retrying.")); }
    finally { if (!controller.signal.aborted) setBusy(false); if (request.current === controller) request.current = null; }
  }
  return <ResourceDialog title={post.kind === "OFFER" ? "Take the next step" : "Offer something useful"} description="A specific introduction, not an unsolicited message. They decide whether to connect." busy={busy} onClose={onClose}>
    <form className={`resource-form ${styles.composerForm}`} onSubmit={submit}><FeedAuthor author={post.author} /><blockquote className={styles.contextQuote}>{post.sanitizedBody.slice(0, 280)}{post.sanitizedBody.length > 280 ? "…" : ""}</blockquote>
      <label><span>How could you help each other?</span><textarea required minLength={10} maxLength={500} rows={4} value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy} placeholder="I have experience with… and could offer…" /></label><small>{message.length}/500 · A connection request is sent only when you press Send.</small>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || message.trim().length < 10}>{busy ? "Sending…" : "Send connection request"}<ArrowUpRight size={15} aria-hidden="true" /></Button></footer>
    </form>
  </ResourceDialog>;
}
