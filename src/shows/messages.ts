/**
 * Inherited sign-on and sign-off wording that names another show (FR-51): the warning, and a draft
 * with this show's name in place of the other's. A plain text swap; nothing is saved until the owner
 * saves the draft.
 */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The other show names the text mentions, longest first. */
export function namesOtherShows(text: string, thisName: string, otherNames: string[]): string[] {
  return [...new Set(otherNames)]
    .filter((n) => n && n.toLowerCase() !== thisName.toLowerCase())
    .sort((a, b) => b.length - a.length)
    .filter((n) => new RegExp(`\\b${escape(n)}\\b`, "i").test(text));
}

export function draftMessage(text: string, thisName: string, otherNames: string[]): string {
  let out = text;
  for (const n of namesOtherShows(text, thisName, otherNames)) out = out.replace(new RegExp(`\\b${escape(n)}\\b`, "gi"), thisName);
  return out;
}
