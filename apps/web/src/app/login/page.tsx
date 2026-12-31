import { redirect } from "next/navigation";
import { config } from "@agentops/server";
import { AuthPage } from "@/components/auth-page";
import { LoginForm } from "@/components/login";
import { currentUser } from "@/lib/session";
export const generateMetadata = () => ({ title: config().PLATFORM_NAME });
export default async function Page() { if (await currentUser()) redirect("/"); return <AuthPage brand={{ name: config().PLATFORM_NAME }} heading="Sign in"><LoginForm /></AuthPage>; }
