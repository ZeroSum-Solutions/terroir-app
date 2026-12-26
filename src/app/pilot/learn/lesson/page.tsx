import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Lesson" };

export default function LessonPage() {
  return <NotReadyPage title="Lesson" />;
}
