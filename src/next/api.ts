/** Calls the broker's API, throwing its error message when it says no. */
export const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`/api/${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json;
};
