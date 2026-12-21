import type { Metadata } from "next";
import { SignIn } from "@/ui/sign-in";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return <main className="signin"><SignIn /></main>;
}
