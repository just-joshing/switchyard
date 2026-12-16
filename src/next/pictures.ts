// Pictures going with a message. As in the CLI, each one leaves an `[image: name]` marker in the
// text where it was added, so the message can refer to it ("the second screenshot") and the agent
// sees where it belongs.

export type Picture = { name: string; mimeType: string; data: string };

export const marker = (p: Picture) => `[image: ${p.name}]`;
export const pictureUrl = (p: Picture) => `data:${p.mimeType};base64,${p.data}`;

/**
 * Names new pictures so each is unique among those already there. A pasted picture has no file
 * behind it and the browser calls every one "image.png", so pasted ones are numbered instead.
 */
export function named(have: Picture[], added: Picture[], pasted: boolean): Picture[] {
  const taken = new Set(have.map((p) => p.name));
  let n = have.filter((p) => p.name.startsWith("pasted-")).length;
  return added.map((p) => {
    let name = pasted ? `pasted-${++n}.${p.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png"}` : p.name || "image.png";
    const [, stem, ext = ""] = /^(.*?)(\.[^.]*)?$/.exec(name)!;
    for (let i = 2; taken.has(name); i++) name = `${stem}-${i}${ext}`;
    taken.add(name);
    return { ...p, name };
  });
}

/**
 * Pictures coming back into a box that may have others by now, as when a queued message is taken
 * back: any whose name is taken is renamed, and its marker in their text with it.
 */
export function rejoin(have: Picture[], back: Picture[], text: string): { pictures: Picture[]; text: string } {
  const pictures = named(have, back, false);
  // One pass, so a new name that matches another picture's old one isn't renamed again.
  const to = new Map(back.map((p, i) => [marker(p), marker(pictures[i])]));
  const any = new RegExp([...to.keys()].map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return { pictures, text: to.size ? text.replace(any, (m) => to.get(m)!) : text };
}

/**
 * Puts text in at the cursor with a space either side. A paste replaces the selection, as pasting
 * does, and always leaves a space after, so what's typed next doesn't run into it.
 */
export function insertAt(text: string, start: number, end: number, added: string, pasting = false): { text: string; caret: number } {
  const before = text.slice(0, start), after = text.slice(pasting ? end : start);
  const spaced = `${before && !/\s$/.test(before) ? " " : ""}${added}${(after || pasting) && !/^\s/.test(after) ? " " : ""}`;
  return { text: before + spaced + after, caret: before.length + spaced.length };
}

/** The text without a removed picture's marker, and the space that came before it. */
export const withoutMarker = (text: string, p: Picture) => text.replace(` ${marker(p)}`, "").replace(marker(p), "");

export const readPicture = (file: File): Promise<Picture> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => { const url = String(r.result); resolve({ name: file.name, mimeType: file.type, data: url.slice(url.indexOf(",") + 1) }); };
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});
