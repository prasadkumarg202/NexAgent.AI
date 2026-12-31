import Link from "next/link";
import { Form } from "./form";
export const LoginForm = ({ slug }: { slug?: string }) => <><Form spec={{ schema: "Login", method: "POST", url: "/auth/login", submit: "Sign in", next: "/", fields: [{ name: "email", label: "Email", type: "email", autoComplete: "username" }, { name: "password", label: "Password", type: "password", autoComplete: "current-password" }] }} />
  <p className="mt-5 text-sm"><Link className="underline" href={slug ? `/forgot?a=${slug}` : "/forgot"}>Forgot your password?</Link></p></>;
