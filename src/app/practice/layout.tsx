import "../lens.css";
import "./recipes.css";
import "./details.css";
import type { ReactNode } from "react";
import { PhoneShell } from "@/lens/ui/phone-shell";

export default function DemoLayout({ children }: { children: ReactNode }) {
  return <div className="lens-practice"><PhoneShell>{children}</PhoneShell></div>;
}
