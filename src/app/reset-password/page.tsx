import { ResetPasswordForm } from "./ResetPasswordForm";

export default function ResetPasswordPage({ searchParams }: { searchParams: { token?: string } }) {
  const token = searchParams?.token || "";

  return (
    <div className="login-page">
      <ResetPasswordForm token={token} />
    </div>
  );
}
