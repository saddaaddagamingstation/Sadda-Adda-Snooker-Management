
import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  Circle,
  Eye,
  EyeOff,
  Loader2,
  ArrowLeft,
  Mail,
  ShieldCheck,
  LockKeyhole,
} from "lucide-react";
import api, { formatApiErrorDetail } from "@/lib/api";

export default function Login() {
  const { login, user } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  // Password recovery states
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotStep, setForgotStep] = useState("email");
  const [forgotEmail, setForgotEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [forgotBusy, setForgotBusy] = useState(false);

  if (user === undefined) return null;

  if (user) {
    navigate("/dashboard");
    return null;
  }

  const submit = async (e) => {
    e.preventDefault();

    if (busy) return;

    setBusy(true);

    const res = await login(email, password, remember);

    setBusy(false);

    if (res.ok) {
      toast.success("Welcome back");
      navigate("/dashboard");
    } else {
      toast.error(res.error || "Login failed");
    }
  };

  // Step 1: Send OTP
  const sendForgotOTP = async (e) => {
    e.preventDefault();

    if (!forgotEmail.trim() || forgotBusy) return;

    setForgotBusy(true);

    try {
      await api.post("/auth/forgot-password", {
        email: forgotEmail.trim(),
      });

      setForgotStep("otp");
      toast.success("If an admin account exists, an OTP has been sent.");
    } catch (error) {
      toast.error(
        formatApiErrorDetail(error.response?.data?.detail) ||
        "Unable to send OTP. Please try again."
      );
    } finally {
      setForgotBusy(false);
    }
  };

  // Step 2: Verify OTP
  const verifyOTP = async (e) => {
    e.preventDefault();

    if (otp.length !== 6 || forgotBusy) return;

    setForgotBusy(true);

    try {
      const { data } = await api.post(
        "/auth/verify-reset-otp",
        {
          email: forgotEmail.trim(),
          otp: otp.trim(),
        }
      );

      setResetToken(data.reset_token);
      setForgotStep("password");

      toast.success("OTP verified successfully.");
    } catch (error) {
      toast.error(
        formatApiErrorDetail(error.response?.data?.detail) ||
        "Incorrect or expired OTP."
      );
    } finally {
      setForgotBusy(false);
    }
  };

  // Step 3: Set new password
  const resetPassword = async (e) => {
    e.preventDefault();

    if (forgotBusy) return;

    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match.");
      return;
    }

    if (newPassword.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }

    setForgotBusy(true);

    try {
      await api.post("/auth/reset-password", {
        token: resetToken,
        password: newPassword,
      });

      toast.success("Password changed successfully. Please sign in.");

      setForgotOpen(false);
      setForgotStep("email");
      setForgotEmail("");
      setOtp("");
      setResetToken("");
      setNewPassword("");
      setConfirmPassword("");
      setPassword("");
    } catch (error) {
      toast.error(
        formatApiErrorDetail(error.response?.data?.detail) ||
        "Unable to reset password. Please try again."
      );
    } finally {
      setForgotBusy(false);
    }
  };

  const closeForgot = () => {
    if (forgotBusy) return;

    setForgotOpen(false);
    setForgotStep("email");
    setOtp("");
    setResetToken("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const stepTitle = {
    email: "Reset your password",
    otp: "Verify your email",
    password: "Create new password",
  };

  const stepDescription = {
    email: "Enter your registered admin email address. We'll send you a 6-digit verification code.",
    otp: `Enter the 6-digit code sent to ${forgotEmail}. The code expires in 5 minutes.`,
    password: "Your email has been verified. Create a new secure password for your admin account.",
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#0A0A0A]">

      {/* Left visual */}
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden">
        <img
          src="https://images.unsplash.com/photo-1593070962926-4169ebeece92?crop=entropy&cs=srgb&fm=jpg&q=85"
          alt="Snooker"
          className="absolute inset-0 w-full h-full object-cover opacity-60"
        />

        <div className="absolute inset-0 bg-gradient-to-tr from-black via-black/70 to-transparent" />

        <div className="relative z-10 p-12 flex flex-col justify-between w-full">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-green-700 flex items-center justify-center shadow-[0_0_30px_rgba(21,128,61,0.6)]">
              <Circle className="w-6 h-6 fill-white/20" />
            </div>

            <div>
              <div className="text-xs uppercase tracking-[0.3em] text-green-400 font-bold">
                Sadda Adda Snooker
              </div>
              <div className="text-xl font-bold tracking-tight">
                Snooker Management Suite
              </div>
            </div>
          </div>

          <div>
            <h1 className="text-5xl xl:text-6xl font-bold tracking-tight leading-[1.05]">
              Run your{" "}
              <span className="text-green-500">snooker</span> club like a champion.
            </h1>

            <p className="mt-6 text-gray-400 text-lg max-w-md">
              Live tables, locked rates, snack orders, instant billing.
              Every cue stroke accounted for.
            </p>
          </div>
        </div>
      </div>

      {/* Right form */}
      <div className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">

          <div className="lg:hidden mb-8 flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-green-700 flex items-center justify-center">
              <Circle className="w-5 h-5 fill-white/20" />
            </div>
            <div className="text-lg font-bold">
              Sadda Adda Snooker
            </div>
          </div>

          {!forgotOpen ? (
            <>
              <div className="text-xs uppercase tracking-[0.25em] text-green-500 font-bold mb-3">
                Welcome back
              </div>

              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight mb-2">
                Sign in to your club
              </h2>

              <p className="text-gray-400 mb-8 text-sm">
                Manage tables, sessions and revenue in real time.
              </p>

              <form
                onSubmit={submit}
                className="space-y-4"
                data-testid="login-form"
              >
                <div>
                  <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                    Email
                  </label>

                  <input
                    data-testid="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-2 w-full h-12 px-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white placeholder-gray-600 focus:outline-none focus:border-green-700 focus:ring-1 focus:ring-green-700"
                    placeholder="you@cuelounge.com"
                  />
                </div>

                <div>
                  <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                    Password
                  </label>

                  <div className="relative mt-2">
                    <input
                      data-testid="login-password"
                      type={show ? "text" : "password"}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-12 px-4 pr-12 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white placeholder-gray-600 focus:outline-none focus:border-green-700 focus:ring-1 focus:ring-green-700"
                      placeholder="••••••••"
                    />

                    <button
                      type="button"
                      onClick={() => setShow(!show)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                      data-testid="toggle-password-visibility"
                    >
                      {show ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between text-sm">
                  <label className="inline-flex items-center gap-2 text-gray-300 cursor-pointer">
                    <input
                      data-testid="remember-me"
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                      className="w-4 h-4 accent-green-600"
                    />
                    Remember me
                  </label>

                  <button
                    type="button"
                    onClick={() => {
                      setForgotEmail(email);
                      setForgotOpen(true);
                      setForgotStep("email");
                    }}
                    className="text-green-500 hover:text-green-400 font-medium"
                    data-testid="forgot-password-link"
                  >
                    Forgot password?
                  </button>
                </div>

                <button
                  data-testid="login-submit-btn"
                  type="submit"
                  disabled={busy}
                  className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-60"
                >
                  {busy ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    "Sign in"
                  )}
                </button>
              </form>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={closeForgot}
                disabled={forgotBusy}
                className="flex items-center gap-2 text-sm text-gray-400 hover:text-white mb-8 disabled:opacity-50"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to login
              </button>

              <div className="w-12 h-12 rounded-xl bg-green-900/30 border border-green-800/40 flex items-center justify-center mb-5">
                {forgotStep === "email" && (
                  <Mail className="w-6 h-6 text-green-500" />
                )}
                {forgotStep === "otp" && (
                  <ShieldCheck className="w-6 h-6 text-green-500" />
                )}
                {forgotStep === "password" && (
                  <LockKeyhole className="w-6 h-6 text-green-500" />
                )}
              </div>

              <div className="text-xs uppercase tracking-[0.25em] text-green-500 font-bold mb-3">
                Admin account recovery
              </div>

              <h2 className="text-3xl font-bold tracking-tight mb-3">
                {stepTitle[forgotStep]}
              </h2>

              <p className="text-gray-400 text-sm mb-8 leading-relaxed">
                {stepDescription[forgotStep]}
              </p>

              {/* Step 1: Email */}
              {forgotStep === "email" && (
                <form onSubmit={sendForgotOTP} className="space-y-4">
                  <div>
                    <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                      Registered admin email
                    </label>

                    <input
                      data-testid="forgot-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      className="mt-2 w-full h-12 px-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white placeholder-gray-600 focus:outline-none focus:border-green-700"
                      placeholder="admin@example.com"
                    />
                  </div>

                  <button
                    data-testid="forgot-submit"
                    type="submit"
                    disabled={forgotBusy || !forgotEmail.trim()}
                    className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {forgotBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Sending OTP...
                      </>
                    ) : (
                      "Send verification code"
                    )}
                  </button>
                </form>
              )}

              {/* Step 2: OTP */}
              {forgotStep === "otp" && (
                <form onSubmit={verifyOTP} className="space-y-4">
                  <div>
                    <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                      6-digit verification code
                    </label>

                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      value={otp}
                      onChange={(e) =>
                        setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))
                      }
                      className="mt-2 w-full h-14 px-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white text-center text-2xl tracking-[0.5em] font-bold focus:outline-none focus:border-green-700"
                      placeholder="000000"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={forgotBusy || otp.length !== 6}
                    className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {forgotBusy ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      "Verify OTP"
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={forgotBusy}
                    onClick={() => {
                      setOtp("");
                      setForgotStep("email");
                    }}
                    className="w-full text-sm text-gray-400 hover:text-green-400 py-2"
                  >
                    Change email address
                  </button>
                </form>
              )}

              {/* Step 3: New password */}
              {forgotStep === "password" && (
                <form onSubmit={resetPassword} className="space-y-4">
                  <div>
                    <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                      New password
                    </label>

                    <div className="relative mt-2">
                      <input
                        type={showNewPassword ? "text" : "password"}
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="w-full h-12 px-4 pr-12 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700"
                        placeholder="Enter new password"
                      />

                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                      >
                        {showNewPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs uppercase tracking-wider text-gray-400 font-semibold">
                      Confirm new password
                    </label>

                    <input
                      type={showNewPassword ? "text" : "password"}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="mt-2 w-full h-12 px-4 rounded-lg bg-[#0f0f0f] border border-[#262626] text-white focus:outline-none focus:border-green-700"
                      placeholder="Confirm new password"
                    />
                  </div>

                  <p className="text-xs text-gray-500 leading-relaxed">
                    Minimum 8 characters, including a letter, a number and a symbol.
                  </p>

                  <button
                    type="submit"
                    disabled={
                      forgotBusy ||
                      !newPassword ||
                      !confirmPassword
                    }
                    className="w-full h-12 rounded-xl bg-green-700 hover:bg-green-800 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {forgotBusy ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Updating password...
                      </>
                    ) : (
                      "Update password"
                    )}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
