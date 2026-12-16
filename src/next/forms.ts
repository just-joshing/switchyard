// A form question (an MCP elicitation): the fields its JSON schema asks for, and the answer the
// filled-in values make.

type Option = { value: string; label: string };
export interface Field {
  key: string; label: string; hint?: string; required: boolean;
  kind: "select" | "multi" | "check" | "number" | "integer" | "text";
  options?: Option[];
  /** The schema's default, as the form holds it: a checkbox's on, a list's picks, any other value as text. */
  start?: unknown;
}

const optionsOf = (f: any): Option[] | undefined => {
  const list: unknown[] | undefined = f?.enum ?? (f?.oneOf ?? f?.anyOf)?.map((o: any) => o.const);
  return list?.map((v, i) => ({ value: String(v), label: f.enumNames?.[i] ?? (f.oneOf ?? f.anyOf)?.[i]?.title ?? String(v) }));
};

/** The schema's fields in order, and the names of any that can't be filled in here (a list of free values). */
export function formFields(schema: any): { fields: Field[]; unsupported: string[] } {
  const required = new Set<string>(schema?.required ?? []);
  const fields: Field[] = [];
  const unsupported: string[] = [];
  for (const [key, f] of Object.entries<any>(schema?.properties ?? {})) {
    const start = f.default === undefined ? undefined : typeof f.default === "boolean" ? f.default : Array.isArray(f.default) ? f.default.map(String) : String(f.default);
    const base = { key, label: f.title ?? key, hint: f.description, required: required.has(key), start };
    const options = optionsOf(f.type === "array" ? f.items : f);
    if (f.type === "array" && !options) unsupported.push(base.label);
    else if (options) fields.push({ ...base, kind: f.type === "array" ? "multi" : "select", options });
    else if (f.type === "boolean") fields.push({ ...base, kind: "check" });
    else if (f.type === "number" || f.type === "integer") fields.push({ ...base, kind: f.type });
    else fields.push({ ...base, kind: "text" });
  }
  return { fields, unsupported };
}

/**
 * The answer's content from what was typed or picked: numbers as numbers, an empty field left out,
 * and the labels of required fields still empty. A checkbox left alone counts as false.
 */
/** The values a form starts with: each field's default. */
export const startValues = (fields: Field[]) => Object.fromEntries(fields.filter((f) => f.start !== undefined).map((f) => [f.key, f.start]));

export function formContent(fields: Field[], values: Record<string, unknown>): { content: Record<string, unknown>; missing: string[] } {
  const content: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const f of fields) {
    const v = values[f.key];
    if (f.kind === "check") content[f.key] = v === true;
    else if (f.kind === "multi" ? Array.isArray(v) && v.length : typeof v === "string" && v.trim() !== "") {
      content[f.key] = f.kind === "number" || f.kind === "integer" ? Number(v) : f.kind === "text" ? String(v).trim() : v;
    }
    if (f.required && !(f.key in content)) missing.push(f.label);
  }
  return { content, missing };
}
