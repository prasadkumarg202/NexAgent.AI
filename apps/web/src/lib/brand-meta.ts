import "server-only";
import type { Metadata } from "next";
import { getBrand } from "./session";
export async function brandMeta(slug: string): Promise<Metadata> {
  const b = await getBrand(slug);
  return b ? { title: b.display_name, ...(b.favicon_version ? { icons: { icon: `/api/v1/brand/${b.org_id}/favicon?v=${b.favicon_version.getTime()}` } } : {}) } : { title: "Sign in" };
}
