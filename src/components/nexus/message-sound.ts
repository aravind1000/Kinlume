"use client";

export const MESSAGE_SOUND_CHANGED = "kinlume:message-sound-changed";
const key = (userId: string) => `kinlume:message-sound:${userId}`;
let context: AudioContext | null = null;
export function messageSoundEnabled(userId: string): boolean {
  try { return window.localStorage.getItem(key(userId)) === "on"; } catch { return false; }
}
export function setMessageSound(userId: string, enabled: boolean): void {
  try { window.localStorage.setItem(key(userId), enabled ? "on" : "off"); } catch { /* The current browser may not allow persistence. */ }
  window.dispatchEvent(new CustomEvent(MESSAGE_SOUND_CHANGED));
}
/** Must be called from an explicit click; browsers can still decline playback. */
export async function enableMessageAudio(): Promise<boolean> {
  try {
    if (typeof window.AudioContext !== "function") return false;
    if (!context || context.state === "closed") context = new AudioContext();
    await context.resume();
    return context.state === "running";
  } catch { return false; }
}
export function playMessageSound(): void {
  if (!context || context.state !== "running") return;
  try {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine"; oscillator.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.07, context.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
    oscillator.connect(gain); gain.connect(context.destination);
    oscillator.start(); oscillator.stop(context.currentTime + 0.18);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  } catch { /* Sound is optional. Never interrupt messaging. */ }
}
