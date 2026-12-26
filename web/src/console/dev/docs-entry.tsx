import { createRoot, type Root } from "react-dom/client"
import { internalDocs } from "./internal-docs"
import { DocsView } from "./docs/view"

// A custom element, like the design playground: the console shows this permission-gated bundle in its own page without
// compiling it into the public one, and leaving the route unmounts it. The page owns the address: it sets `doc`, and
// the element asks it to move with a `docs-navigate` event ({ slug, hash }). It brings no stylesheet: the console's own
// styles apply, and every class the element map uses is in them (its sources are part of the public build).
const href = (slug: string) => `/dev/docs?doc=${slug}`
customElements.define("internal-docs", class extends HTMLElement {
  static observedAttributes = ["doc"]
  root?: Root
  // A property as well as the attribute, so a host that sets either one shows the same page.
  get doc() { return this.getAttribute("doc") ?? undefined }
  set doc(value: string | undefined) { value === undefined ? this.removeAttribute("doc") : this.setAttribute("doc", value) }
  connectedCallback() {
    // The console's React root shares this document; the prefix keeps generated ids apart.
    this.root = createRoot(this, { identifierPrefix: "docs-" })
    this.render()
  }
  disconnectedCallback() { this.root?.unmount(); this.root = undefined }
  attributeChangedCallback() { this.render() }
  render() {
    this.root?.render(<DocsView docs={internalDocs} doc={this.doc} href={href}
      go={(slug, hash) => this.dispatchEvent(new CustomEvent("docs-navigate", { detail: { slug, hash }, bubbles: true, composed: true }))} />)
  }
})
