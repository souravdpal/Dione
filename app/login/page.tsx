import { DioneBuddy } from "@/components/brand/DioneBuddy";
import { LoginForm } from "@/components/auth/LoginForm";

export default function LoginPage() {
  return (
    <>
      <LoginForm />
      <DioneBuddy localOnly context={{ page: "login", topic: "login", facts: ["Not signed in yet"] }} />
    </>
  );
}
