"use client";

import Link from "@/lens/navigation";
import { usePathname } from "@/lens/navigation";
import { CalendarDays, History, Utensils, House, GlassWater, ListChecks, Wine } from "lucide-react";

const TABS = [
  { id: "today", href: "/", label: "Today", Icon: CalendarDays },
  { id: "wines", href: "/wines", label: "Wines", Icon: Wine },
  { id: "count", href: "/count", label: "Count", Icon: ListChecks },
  { id: "service", href: "/service", label: "Service", Icon: GlassWater },
];

const CELLAR_TABS = [
  { id: "home", href: "/collector", label: "Home", Icon: House },
  { id: "cellar", href: "/collector/cellar", label: "Cellar", Icon: Wine },
  { id: "tonight", href: "/collector/tonight", label: "Tonight", Icon: Utensils },
  { id: "activity", href: "/collector/activity", label: "Activity", Icon: History },
];

/** 64 px frosted tab bar: the current tab is a raised glass slab. */
export function TabBar() {
  const path = usePathname() ?? "/";
  const tabs = path.startsWith("/collector") ? CELLAR_TABS : TABS;
  return (
    <nav aria-label="Main" className="tabs-frost grid min-h-(--chrome-tabbar-total) grid-cols-4 gap-3xs px-xs pt-3xs pb-[calc(var(--safe-bottom)+4px)]">
      {tabs.map((tab) => {
        const { id, href, label, Icon } = tab;
        const current = path === href;
        return (
          <Link key={id} href={href} data-testid={`tab-${id}`} aria-current={current ? "page" : undefined}
            className={`flex min-h-[52px] min-w-11 flex-col items-center justify-center gap-2xs rounded-[18px] p-3xs text-micro font-semibold normal-case tracking-normal focus-ring ${current ? "tab-on" : "border border-transparent text-ink-mute hover:text-ink"}`}>
            <Icon size={20} strokeWidth={1.75} aria-hidden="true" />{label}
          </Link>
        );
      })}
    </nav>
  );
}
