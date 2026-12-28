"use client";

import { useId, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";

/** A field to search in, with a button to empty it that a finger can hit. The browser's own one is too small. */
export function SearchField({ label, strong = false, hint, value, onChange }: { label: string; strong?: boolean; hint?: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={cn("text-control", strong && "font-semibold")}>{label}</label>
      <div className="mt-xs flex items-center gap-xs">
        <input
          ref={input} id={id} type="search" maxLength={100} autoComplete="off" placeholder={hint} className={cn(INPUT, "mt-0 min-w-0 flex-1 placeholder:text-grey [&::-webkit-search-cancel-button]:hidden")}
          value={value} onChange={({ target }) => onChange(target.value)}
        />
        {value ? <PressButton size="sm" onClick={() => { onChange(""); input.current?.focus(); }}>Clear</PressButton> : null}
      </div>
    </div>
  );
}
