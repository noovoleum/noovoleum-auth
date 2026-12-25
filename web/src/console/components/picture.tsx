import { useRef, useState } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

const SIDE = 256 // what the server accepts at most

/** The middle square of any picture the browser can read, as the small PNG the server takes. */
async function square(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That file isn’t a picture this browser can read.") })
  try {
    const side = Math.min(bitmap.width, bitmap.height), canvas = document.createElement("canvas")
    canvas.width = canvas.height = SIDE
    canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIDE, SIDE)
    return await new Promise((done, fail) => canvas.toBlob((blob) => blob ? done(blob) : fail(new Error("Could not read that picture.")), "image/png"))
  } finally { bitmap.close() }
}

/** A person's or an organization's picture, with upload and remove for whoever may change it. */
export function Picture({ image, name, url, canEdit, className, onSaved }: { image?: string; name: string; url: string; canEdit: boolean; className?: string; onSaved: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const send = async (file?: File) => {
    setBusy(true)
    try {
      const res = await fetch(url, file ? { method: "PUT", body: await square(file), headers: { "content-type": "image/png" } } : { method: "DELETE" })
      if (!res.ok) throw new Error(res.status === 403 ? "You don’t have access to this action." : "Could not save the picture.")
      toast.success(file ? "Picture saved" : "Picture removed")
      onSaved()
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save the picture.") }
    finally { setBusy(false) }
  }
  return <>
    <Avatar className={cn("size-12", className)}>
      {image && <AvatarImage src={image} alt="" />}
      <AvatarFallback className={cn("bg-primary/10 text-base font-semibold text-primary", className)}>{name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")}</AvatarFallback>
    </Avatar>
    {canEdit && <>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Choose a picture" className="sr-only" tabIndex={-1}
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void send(file) }} />
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Saving…" : image ? "Change" : "Upload"}</Button>
      {image && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void send()}>Remove</Button>}
    </>}
  </>
}
