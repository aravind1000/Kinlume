"use client";

import { useState } from "react";
import { ImageOff } from "lucide-react";
import type { FeedImageDto } from "@/domain/feed-images";
import { ResourceDialog } from "./resource-dialog";
import styles from "./feed.module.css";

export function FeedPhoto({ image, expanded = false }: { image: FeedImageDto; expanded?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className={styles.photoUnavailable}><ImageOff size={20} aria-hidden="true" />Photo unavailable</span>;
  // Protected same-origin media requires the viewer's session and fresh authorization.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={expanded ? styles.expandedPhoto : styles.photo} src={image.url} width={image.width} height={image.height} alt={image.altText || "Photo shared with this signal"} loading={expanded ? "eager" : "lazy"} onError={() => setFailed(true)} />;
}

export function FeedPhotos({ images }: { images: FeedImageDto[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const image = images.find((item) => item.id === selected);
  if (!images.length) return null;
  return <><div className={styles.photos} data-count={images.length}>{images.map((item, index) => <button type="button" key={item.id} aria-label={`Open photo ${index + 1}`} onClick={() => setSelected(item.id)}><FeedPhoto image={item} /></button>)}</div>
    {image ? <ResourceDialog title={`Photo ${images.indexOf(image) + 1} of ${images.length}`} description={image.altText || "Shared with the same audience as this signal."} onClose={() => setSelected(null)}><FeedPhoto key={image.id} image={image} expanded />{images.length > 1 ? <div className={styles.photoNavigation}>{images.map((item, index) => <button key={item.id} type="button" aria-label={`View photo ${index + 1}`} aria-pressed={item.id === image.id} onClick={() => setSelected(item.id)}>{index + 1}</button>)}</div> : null}</ResourceDialog> : null}</>;
}
