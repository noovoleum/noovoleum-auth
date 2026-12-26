import type { ComponentType } from "react"

export type MDXProps = { components?: MDXComponents }
/** One document. `file` is its path in the repository: relative links in the text resolve from it. `listed: false`
 *  keeps a page out of the list (it still opens at `?doc=slug`). */
export type DocEntry = { slug: string; title: string; category: string; file: string; content: ComponentType<MDXProps>; listed?: boolean }

export const REPOSITORY = "https://github.com/noovoleum/noovoleum-auth/"
/** A relative path from a document, resolved the way a link in the file is (`../x.md#part` → `x.md`, `part`). */
export const resolve = (file: string, href: string): { path: string; hash: string } => {
  const [path = "", hash = ""] = href.split("#")
  const url = new URL(path, `https://repository.invalid/${file}`)
  return { path: decodeURIComponent(url.pathname.slice(1)), hash }
}
