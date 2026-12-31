"use client";
import { useState } from "react";
import { Form } from "@/components/form";
export function ForgotForm({ slug }: { slug?: string }) {
  const [sent, setSent] = useState(false);
  if (sent) return <p role="status">If that email has an account, a reset link is on its way. It expires in 1 hour.</p>;
  return <Form onDone={() => setSent(true)} spec={{ schema: "Forgot", method: "POST", url: "/auth/forgot", submit: "Email me a link", fields: [{ name: "email", label: "Email", type: "email", autoComplete: "username" }, ...(slug ? [{ name: "slug", label: "", type: "hidden" as const, value: slug }] : [])] }} />;
}
