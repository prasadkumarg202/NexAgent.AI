import { notFound } from "next/navigation";
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function isId(v: string) { if (!UUID.test(v)) notFound(); return v; }
