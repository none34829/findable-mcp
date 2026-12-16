/**
 * Text copied from a checked site is untrusted. It is cleaned, cut short, and
 * stripped of anything that could let it pass as our own words or close the
 * markers we put around it.
 */
// eslint-disable-next-line no-control-regex, no-misleading-character-class
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;

export function quoteSite(text: string, max = 140): string {
  const clean = text
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Angle quotes too: «» are the marks our text output puts around site text.
    .replace(/[<«]/g, "‹")
    .replace(/[>»]/g, "›")
    .replace(/`/g, "'");
  // By code point, so cutting never leaves half a character behind.
  const characters = Array.from(clean);
  return characters.length > max ? `${characters.slice(0, max - 1).join("").trimEnd()}…` : clean;
}
