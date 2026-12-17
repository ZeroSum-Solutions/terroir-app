import type { Metadata } from "next";
import { ServiceScreen } from "@/lens/features/service/service-screen";

export const metadata: Metadata = { title: "Service" };

export default function Page() {
  return <ServiceScreen />;
}
