// Mockup state switch: ?state=<name>&theme=dark. Shows only [data-state=<name>]; default = first.
document.addEventListener("DOMContentLoaded", () => {
  const q = new URLSearchParams(location.search)
  if (q.get("theme") === "dark") document.documentElement.classList.add("dark")
  const all = [...document.querySelectorAll("[data-state]")]
  const want = q.get("state") ?? all[0]?.dataset.state.split(" ")[0]
  for (const el of all) el.hidden = !el.dataset.state.split(" ").includes(want)
})
