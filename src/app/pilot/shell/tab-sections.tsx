import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { isCurrent, type ConsumerTab } from "./consumer-tabs";
import styles from "./tab-sections.module.css";

/** The places inside the open tab. Words only: the tab already carries the icon. */
export function TabSections({ tab, pathname }: { tab: ConsumerTab; pathname: string }) {
  return (
    <nav aria-label={`Inside ${tab.label}`} className={styles.sections}>
      {tab.sections.map((section) => (
        <Link key={section.label} href={section.href} onClick={guarded(section.href)} aria-current={isCurrent(section, pathname) ? "page" : undefined} className="focus-ring">
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
