import { notFound } from "next/navigation";
export function isId(v: string) { if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)) notFound(); return v; }
