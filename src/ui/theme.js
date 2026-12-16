// Picks the theme before the first paint, so a page never flashes the wrong one. "system" follows
// macOS between Night yard and Daylight; every window and canvas follows a change made in any.
window.switchyardTheme = function () {
  var t = localStorage.getItem("switchyard:theme") || "system";
  if (t === "system") t = matchMedia("(prefers-color-scheme: light)").matches ? "daylight" : "night";
  document.documentElement.dataset.theme = t;
  tintTitleBar();
};
// Edge paints an installed Switchyard app's title bar in the theme-color; a plain --app window ignores
// it. A change made while the page loads sometimes never reached the title bar, so index.html loads
// style.css before this script, and the tag is only added once its colour is known. Canvases, which
// have no manifest, get no tag.
function tintTitleBar() {
  var color = getComputedStyle(document.documentElement).getPropertyValue("--rail-bg").trim();
  if (!color || !document.querySelector('link[rel="manifest"]')) return;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = color;
  else document.head.appendChild(Object.assign(document.createElement("meta"), { name: "theme-color", content: color }));
}
switchyardTheme();
matchMedia("(prefers-color-scheme: light)").addEventListener("change", switchyardTheme);
addEventListener("storage", function (e) { if (e.key === "switchyard:theme" || e.key === null) switchyardTheme(); });
