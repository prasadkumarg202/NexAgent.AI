import { brandStyle } from "@/lib/session";
export function AuthPage({ brand, heading, note, children }: { brand: { name: string; color?: string; logo?: string | null; support?: string | null }; heading: string; note?: string; children: React.ReactNode }) {
  return <main style={brand.color ? brandStyle(brand.color) : undefined} className="grid min-h-dvh place-items-center px-4 py-10">
    <div className="w-full max-w-sm">
      <div className="mb-8 flex items-center gap-3 font-semibold">{brand.logo ? <img src={brand.logo} alt={brand.name} className="max-h-10 max-w-48 object-contain" /> : <><span aria-hidden className="grid size-9 place-items-center rounded-md bg-brand text-on-brand">{brand.name[0]}</span>{brand.name}</>}</div>
      <h1 className="text-2xl font-semibold">{heading}</h1>{note && <p className="mt-1 text-soft">{note}</p>}
      <div className="mt-6">{children}</div>
      {brand.support && <p className="mt-8 text-sm text-soft">Need help? <a className="underline" href={`mailto:${brand.support}`}>{brand.support}</a></p>}
    </div></main>;
}
export const logoUrl = (b: { org_id: string; logo_version: Date | null } | undefined) => (b?.logo_version ? `/api/v1/brand/${b.org_id}/logo?v=${b.logo_version.getTime()}` : null);
