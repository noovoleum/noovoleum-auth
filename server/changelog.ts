// What each release changed. A release is one commit on main, so the list is main's own history: nobody writes it.
// The image build fills changelog.txt (`git log`, in ci.yml and deploy-dev.yml); in the repository it stays empty.
import log from "./changelog.txt" with { type: "text" }

export type Release = { at: string; kind: "new" | "fixed" | "changed" | "internal"; title: string; pr: number | null; url: string | null }

const KINDS: Record<string, Release["kind"]> = { feat: "new", fix: "fixed", perf: "changed", style: "changed", ...Object.fromEntries(
  ["build", "cd", "chore", "ci", "deps", "design", "docs", "refactor", "test"].map((k) => [k, "internal"])) }

/** `git log --format=%x1e%cI%x1f%s%x1f%b`. A merge names its pull request in the subject and carries the title in the body; a squash has both in the subject. */
export function releases(text: string): Release[] {
  return text.split("\x1e").slice(1).map((entry) => {
    const [at = "", subject = "", body = ""] = entry.split("\x1f")
    const merge = /^Merge pull request #(\d+) /.exec(subject)
    const squash = /^(.*) \(#(\d+)\)$/.exec(subject)
    const full = (merge && body.trim().split("\n")[0]) || squash?.[1] || subject
    const [, type = "", title = full] = /^([a-z]+)(?:\([^)]*\))?!?: +(.+)$/.exec(full) ?? []
    const kind = Object.hasOwn(KINDS, type) ? KINDS[type] : undefined
    const pr = Number(merge?.[1] ?? squash?.[2]) || null
    // An area prefix such as "ui:" is not a kind; it stays in the title.
    return { at, kind: kind ?? "changed", title: kind ? title : full, pr, url: pr ? `https://github.com/noovoleum/noovoleum-auth/pull/${pr}` : null }
  })
}

export const changelog = releases(log)
