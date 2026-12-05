/** Private image references only; storage keys and provider URLs never leave the server. */
export type FeedImageDto = Readonly<{
  id: string;
  url: string;
  mimeType: "image/webp";
  width: number;
  height: number;
  sizeBytes: number;
  altText: string;
  position: number;
}>;

export type FeedImageInput = Readonly<{ id: string; altText?: string }>;
export const MAX_FEED_IMAGES = 4;
