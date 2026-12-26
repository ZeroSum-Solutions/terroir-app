import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Post" };

export default function PostPage() {
  return <NotReadyPage title="Post" />;
}
