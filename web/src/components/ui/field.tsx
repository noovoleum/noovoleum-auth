import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import {
  Field as SdkField,
  FieldDescription as SdkFieldDescription,
  FieldError as SdkFieldError,
  FieldGroup as SdkFieldGroup,
  FieldLabel as SdkFieldLabel,
  FieldLegend as SdkFieldLegend,
  FieldSet as SdkFieldSet,
} from "@ui-sdk/react/field"
import { cn } from "@/lib/utils"
import { Separator } from "@/components/ui/separator"

type Cls = { className?: string }

function FieldSet({ className, ...props }: Omit<React.ComponentProps<typeof SdkFieldSet>, "className"> & Cls) {
  return <SdkFieldSet className={cn("flex flex-col gap-6 has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3", className)} {...props} />
}

function FieldLegend({ className, variant = "legend", ...props }: Omit<React.ComponentProps<typeof SdkFieldLegend>, "className"> & Cls & { variant?: "legend" | "label" }) {
  return <SdkFieldLegend data-variant={variant} className={cn("mb-3 font-medium data-[variant=legend]:text-base data-[variant=label]:text-sm", className)} {...props} />
}

function FieldGroup({ className, ...props }: Omit<React.ComponentProps<typeof SdkFieldGroup>, "className"> & Cls) {
  return (
    <SdkFieldGroup
      className={cn("group/field-group @container/field-group flex w-full flex-col gap-7 data-[slot=checkbox-group]:gap-3 [&>[data-slot=field-group]]:gap-4", className)}
      {...props}
    />
  )
}

const fieldVariants = cva("group/field flex w-full gap-3 data-invalid:text-destructive", {
  variants: {
    orientation: {
      vertical: ["flex-col [&>*]:w-full [&>.sr-only]:w-auto"],
      horizontal: [
        "flex-row items-center",
        "[&>[data-slot=field-label]]:flex-auto",
        "has-[>[data-slot=field-content]]:items-start has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      ],
      responsive: [
        "flex-col @md/field-group:flex-row @md/field-group:items-center [&>*]:w-full @md/field-group:[&>*]:w-auto [&>.sr-only]:w-auto",
        "@md/field-group:[&>[data-slot=field-label]]:flex-auto",
        "@md/field-group:has-[>[data-slot=field-content]]:items-start @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      ],
    },
  },
  defaultVariants: { orientation: "vertical" },
})

function Field({
  className,
  orientation = "vertical",
  "data-invalid": dataInvalid,
  invalid,
  ...props
}: Omit<React.ComponentProps<typeof SdkField>, "className"> & Cls & VariantProps<typeof fieldVariants> & { "data-invalid"?: boolean }) {
  return (
    <SdkField
      data-orientation={orientation}
      invalid={invalid ?? (dataInvalid ? true : undefined)}
      className={cn(fieldVariants({ orientation }), className)}
      {...props}
    />
  )
}

function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="field-content" className={cn("group/field-content flex flex-1 flex-col gap-1.5 leading-snug", className)} {...props} />
}

function FieldLabel({ className, ...props }: Omit<React.ComponentProps<typeof SdkFieldLabel>, "className"> & Cls) {
  return (
    <SdkFieldLabel
      className={cn(
        "group/field-label peer/field-label flex w-fit items-center gap-2 text-sm leading-snug font-medium select-none group-data-disabled/field:opacity-50",
        "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col has-[>[data-slot=field]]:rounded-md has-[>[data-slot=field]]:border [&>*]:data-[slot=field]:p-4",
        "has-data-checked:border-primary has-data-checked:bg-primary/5 dark:has-data-checked:bg-primary/10",
        className
      )}
      {...props}
    />
  )
}

function FieldTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="field-title" className={cn("flex w-fit items-center gap-2 text-sm leading-snug font-medium group-data-disabled/field:opacity-50", className)} {...props} />
}

function FieldDescription({ className, ...props }: Omit<React.ComponentProps<typeof SdkFieldDescription>, "className"> & Cls) {
  return (
    <SdkFieldDescription
      className={cn(
        "text-sm leading-normal font-normal text-muted-foreground group-has-[[data-orientation=horizontal]]/field:text-balance",
        "last:mt-0 nth-last-2:-mt-1 [[data-variant=legend]+&]:-mt-1.5",
        "[&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
        className
      )}
      {...props}
    />
  )
}

function FieldSeparator({ children, className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="field-separator" data-content={!!children} className={cn("relative -my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2", className)} {...props}>
      <Separator className="absolute inset-0 top-1/2" />
      {children && <span className="relative mx-auto block w-fit bg-background px-2 text-muted-foreground" data-slot="field-separator-content">{children}</span>}
    </div>
  )
}

// Call sites render the error only when they have one, so it always shows.
function FieldError({ className, match = true, ...props }: Omit<React.ComponentProps<typeof SdkFieldError>, "className"> & Cls) {
  return <SdkFieldError role="alert" match={match} className={cn("text-sm font-normal text-destructive", className)} {...props} />
}

export { Field, FieldLabel, FieldDescription, FieldError, FieldGroup, FieldLegend, FieldSeparator, FieldSet, FieldContent, FieldTitle }
