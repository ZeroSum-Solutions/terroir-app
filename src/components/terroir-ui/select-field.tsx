import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** A native select whose arrow sits inside the rounded edge. The browser's own arrow hugs the border. */
export function SelectField({ className, children, ...props }: ComponentProps<"select">) {
  return <span className="relative block min-w-0">
    <select {...props} className={cn("appearance-none", className, "pr-10")}>{children}</select>
    <span aria-hidden="true" className="pointer-events-none absolute right-3.5 bottom-0 flex h-12 items-center text-ink-soft"><ChevronDown size={18} strokeWidth={1.75} /></span>
  </span>;
}
