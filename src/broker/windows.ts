// Where each Switchyard window sits in AeroSpace. A window reports itself when it gains focus, and the
// broker reads AeroSpace's focused window then, which is that one. AeroSpace reads no title from the
// installed Switchyard app's windows (see edge.ts), so the app's bundle id is what marks one as ours.

const BROWSER_BUNDLES = new Set(["com.microsoft.edgemac", "com.google.Chrome", "com.brave.Browser", "org.chromium.Chromium"]);

/**
 * The AeroSpace window id and workspace of the focused window, from
 * `list-windows --focused --format '%{workspace}|%{window-id}|%{app-bundle-id}'`, if it's an Edge or
 * Switchyard app window, or a window of another browser it opens windows in (see BROWSER in paths.ts).
 */
export function focusedPlacement(focused: string, appBundleId?: string): { aerospaceId: string; workspace: string } | undefined {
  const [workspace, aerospaceId, bundle] = focused.trim().split("|");
  const ours = BROWSER_BUNDLES.has(bundle) || (!!appBundleId && bundle === appBundleId);
  return workspace && aerospaceId && ours ? { aerospaceId, workspace } : undefined;
}

/** Each window's workspace, from `list-windows --all --format '%{window-id}|%{workspace}'`. */
export function workspacesById(listing: string): Map<string, string> {
  return new Map(listing.split("\n").map((l) => l.trim().split("|")).filter(([id, ws]) => id && ws).map(([id, ws]) => [id, ws]));
}
