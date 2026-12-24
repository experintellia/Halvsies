// Initials-in-a-circle. Colour is a deterministic hash of the member id (not
// random), so every peer renders the same avatar colour for the same member.
import type { Member } from "../../state/model";

export interface AvatarProps {
  member: Pick<Member, "id" | "name">;
  /** diameter in px, default 32 */
  size?: number;
}

function hashHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) >>> 0;
  }
  return h % 360;
}

// First grapheme, not first UTF-16 unit: "🏰"[0] is half a surrogate pair.
// Intl.Segmenter keeps ZWJ emoji and flags whole; code points are the fallback
// for engines without it (Firefox < 125).
const Segmenter = (
  Intl as {
    Segmenter?: new () => { segment(s: string): Iterable<{ segment: string }> };
  }
).Segmenter;

function firstGrapheme(s: string): string {
  if (Segmenter)
    for (const { segment } of new Segmenter().segment(s)) return segment;
  return Array.from(s)[0] ?? "";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = firstGrapheme(parts[0]);
  const last = parts.length > 1 ? firstGrapheme(parts[parts.length - 1]) : "";
  return (first + last).toUpperCase();
}

const SATURATION = 0.55;

/** WCAG contrast of white text on hsl(hue, 55%, lightness). */
function whiteContrast(hue: number, lightness: number): number {
  const a = SATURATION * Math.min(lightness, 1 - lightness);
  const linear = (n: number): number => {
    const k = (n + hue / 30) % 12;
    const c = lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance =
    0.2126 * linear(0) + 0.7152 * linear(8) + 0.0722 * linear(4);
  return 1.05 / (luminance + 0.05);
}

/**
 * At one lightness, yellows and greens are far brighter than blues, and white
 * initials faded on them. Darken each hue until they read (WCAG AA, 4.5:1).
 */
export function avatarColor(id: string): string {
  const hue = hashHue(id);
  let percent = 42;
  // 4.6, so rounding to 8-bit colour can't drop it below 4.5.
  while (whiteContrast(hue, percent / 100) < 4.6) percent--;
  return `hsl(${hue}, ${SATURATION * 100}%, ${percent}%)`;
}

export function Avatar({ member, size = 32 }: AvatarProps) {
  const style = {
    width: `${size}px`,
    height: `${size}px`,
    fontSize: `${Math.max(10, Math.round(size * 0.4))}px`,
    background: avatarColor(member.id),
  };
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {initials(member.name)}
    </span>
  );
}
