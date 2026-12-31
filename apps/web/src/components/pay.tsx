"use client";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "./ui";
export function PayButton({ id, label }: { id: string; label: string }) {
  const m = useMutation({ mutationFn: () => api<{ url: string }>("POST", `/invoices/${id}/pay`), onSuccess: (r) => location.assign(r.url), onError: (e) => toast.error(e.message) });
  return <Button disabled={m.isPending || m.isSuccess} onClick={() => m.mutate()}>{m.isPending || m.isSuccess ? "Opening…" : label}</Button>;
}
export const PrintButton = () => <Button variant="outline" onClick={() => print()}>Print or save as PDF</Button>;
/** Shown after someone comes back from the payment page. Only a confirmed payment changes the invoice. */
export function Waiting() {
  const router = useRouter(), [n, setN] = useState(0);
  useEffect(() => { if (n >= 20) return; const t = setTimeout(() => { router.refresh(); setN(n + 1); }, 3000); return () => clearTimeout(t); }, [n, router]);
  return <p role="status" className="mb-6 rounded-md bg-tint px-4 py-3 print:hidden">{n < 20 ? "Checking for your payment. This usually takes a few seconds." : "Your payment isn't confirmed yet. If you paid, this page will show it once the payment company confirms, and you don't need to pay again."}</p>;
}
export function CheckDomain({ id }: { id: string }) {
  const router = useRouter();
  const m = useMutation({ mutationFn: () => api<{ status: string; problem: string | null }>("POST", `/domains/${id}/check`), onSuccess: (r) => { if (r.problem) toast.error(r.problem); else toast.success("This address is working"); router.refresh(); }, onError: (e) => toast.error(e.message) });
  return <Button variant="outline" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Checking…" : "Check now"}</Button>;
}
