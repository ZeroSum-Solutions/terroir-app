import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { isCurrent, type ConsumerTab } from "./consumer-tabs";
import styles from "./tab-sections.module.css";

/** The places inside the open tab. Words only: the tab already carries the icon. `held` keeps the row's room and shows nothing. */
export function TabSections({ tab, pathname, held = false }: { tab: ConsumerTab; pathname: string; held?: boolean }) {
  return (
    <nav aria-label={`Inside ${tab.label}`} className={styles.sections} data-held={held}>
      <p className={`shell-section-label ${styles.name}`} aria-hidden="true">{tab.label}</p>
      {tab.sections.map((section) => (
        <Link key={section.href} href={section.href} onClick={guarded(section.href)} aria-current={isCurrent(section, pathname) ? "page" : undefined} className="focus-ring">
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
