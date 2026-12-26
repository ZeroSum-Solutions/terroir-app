import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Your age" };

export default function AgePage() {
  return <NotReadyPage title="Your age" />;
}
