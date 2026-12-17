import Link from "next/link";
import { usePathname as useRoute, useRouter as useNext } from "next/navigation";
import type { ComponentProps } from "react";

const practice = (path: string) => "/practice" + (path === "/" ? "" : path);
export function usePathname() { return useRoute().slice("/practice".length) || "/"; }
export function useRouter() {
  const router = useNext();
  return { push: (path: string) => router.push(practice(path)) };
}
export default function PracticeLink({href,...props}: Omit<ComponentProps<typeof Link>,"href"> & {href:string}) {
  return <Link href={practice(href)} {...props}/>;
}
