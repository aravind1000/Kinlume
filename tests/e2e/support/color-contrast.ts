export type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

/** Computed browser colors use rgb()/rgba(); reject unsupported values rather than silently passing. */
export function parseComputedColor(value: string): Rgba {
  const match = /^rgba?\(([^)]+)\)$/u.exec(value.trim());
  if (!match) throw new Error(`Unsupported computed color: ${value}`);
  const channels = match[1]!.split(/\s*[,/]\s*|\s+/u).filter(Boolean).map(Number);
  if ((channels.length !== 3 && channels.length !== 4)
    || channels.some((channel) => !Number.isFinite(channel))
    || channels.slice(0, 3).some((channel) => channel < 0 || channel > 255)
    || (channels.length === 4 && (channels[3]! < 0 || channels[3]! > 1))) {
    throw new Error(`Invalid computed color: ${value}`);
  }
  return [channels[0]!, channels[1]!, channels[2]!, channels[3] ?? 1];
}

export function compositeColor(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] + background[3] * (1 - foreground[3]);
  if (alpha === 0) return [0, 0, 0, 0];
  const blend = (channel: 0 | 1 | 2): number => (
    foreground[channel] * foreground[3] + background[channel] * background[3] * (1 - foreground[3])
  ) / alpha;
  return [blend(0), blend(1), blend(2), alpha];
}

function luminance(color: Rgba): number {
  const linear = color.slice(0, 3).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const solidBackground = compositeColor(background, [255, 255, 255, 1]);
  const renderedText = compositeColor(foreground, solidBackground);
  const first = luminance(renderedText);
  const second = luminance(solidBackground);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
