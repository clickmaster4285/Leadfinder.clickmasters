import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Eye,
  EyeOff,
  Loader2,
  LockKeyhole,
  Mail,
  MapPin,
  MessageCircle,
  Radar,
  RefreshCw,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { queryKeys, useAuth } from "@/hooks/queries";
import { AUTH_EVENT, ApiError, api } from "@/lib/api";

/**
 * Shows the app only to signed-in users. Otherwise renders "not set up yet" instructions, the sign-in form,
 * or the "choose a new password" step for accounts created with a temporary password.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data, isPending, isError, error, refetch, user } = useAuth();

  // Any API call that finds the session gone re-checks who is signed in.
  useEffect(() => {
    const onAuth = () => void qc.invalidateQueries({ queryKey: queryKeys.auth, exact: true });
    window.addEventListener(AUTH_EVENT, onAuth);
    return () => window.removeEventListener(AUTH_EVENT, onAuth);
  }, [qc]);

  if (isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }
  if (isError) {
    return (
      <AuthShell title="Can't reach Lead Finder" description={error.message}>
        <Button className="h-11 w-full" onClick={() => void refetch()}>
          <RefreshCw className="h-4 w-4" /> Try again
        </Button>
      </AuthShell>
    );
  }
  if (data.setupRequired) return <NotInitializedScreen onRetry={() => void refetch()} />;
  if (!user) return <LoginScreen />;
  if (user.mustChangePassword) return <ForcedPasswordScreen name={user.name} />;
  return <>{children}</>;
}

/** Signs out and drops every cached query so the next user starts clean. */
export function useSignOut() {
  const qc = useQueryClient();
  return async () => {
    try {
      await api.logout();
    } finally {
      await resetForNewUser(qc);
    }
  };
}

/** Drops cached data from the previous user, then re-checks who is signed in. */
async function resetForNewUser(qc: ReturnType<typeof useQueryClient>) {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
  await qc.invalidateQueries({ queryKey: queryKeys.auth, exact: true });
}

const FEATURES: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: MapPin,
    title: "Leads from Google Maps",
    text: "Businesses with phone numbers, emails, ratings and websites.",
  },
  {
    icon: MessageCircle,
    title: "Email and WhatsApp outreach",
    text: "Personal messages for every business, tracked on its timeline.",
  },
  {
    icon: Users,
    title: "One pipeline for the team",
    text: "Tasks, follow-ups and owners, so every lead has someone on it.",
  },
  {
    icon: BarChart3,
    title: "Reports that show what works",
    text: "Contacts, replies and deals won, per campaign and per person.",
  },
];

/** ClickMasters cursor-click mark (same as the app icon) plus the product name. */
function Logo() {
  return (
    <div className="flex items-center gap-3">
      <img
        src="/favicon.svg"
        alt="ClickMasters"
        className="h-11 w-11 rounded-xl shadow-lg shadow-black/30 ring-1 ring-white/15"
      />
      <div className="leading-tight">
        <p className="font-display text-lg font-bold text-sidebar-accent-foreground">
          ClickMasters
        </p>
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-sidebar-primary">
          Lead Finder
        </p>
      </div>
    </div>
  );
}

/** Full-page backdrop: faint grid, soft glows and a slowly sweeping radar (decoration only). */
function AuthBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute inset-0 text-sidebar-foreground opacity-[0.06]"
        style={{
          backgroundImage:
            "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage: "radial-gradient(ellipse at 30% 45%, black 25%, transparent 75%)",
          WebkitMaskImage: "radial-gradient(ellipse at 30% 45%, black 25%, transparent 75%)",
        }}
      />
      <div className="absolute -left-40 -top-40 h-[34rem] w-[34rem] rounded-full bg-sidebar-primary/15 blur-3xl" />
      <div className="absolute -bottom-56 -right-40 h-[40rem] w-[40rem] rounded-full bg-primary/30 blur-3xl" />

      <div className="absolute -left-24 top-1/2 hidden h-[46rem] w-[46rem] -translate-y-1/2 lg:block">
        <svg viewBox="0 0 600 600" className="absolute inset-0 h-full w-full text-sidebar-primary">
          {[70, 140, 210, 280].map((r, i) => (
            <circle
              key={r}
              cx="300"
              cy="300"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.18 - i * 0.035}
              strokeWidth="1.2"
              strokeDasharray={i % 2 ? "4 8" : undefined}
            />
          ))}
          <circle cx="300" cy="300" r="5" fill="currentColor" fillOpacity="0.6" />
          <circle cx="410" cy="200" r="4" fill="currentColor" fillOpacity="0.8" />
          <circle cx="190" cy="390" r="3.5" fill="currentColor" fillOpacity="0.6" />
          <circle cx="455" cy="420" r="3" fill="currentColor" fillOpacity="0.5" />
        </svg>
        <div
          className="absolute inset-[3.5%] rounded-full motion-safe:animate-[spin_10s_linear_infinite]"
          style={{
            background:
              "conic-gradient(from 0deg, color-mix(in oklch, var(--sidebar-primary) 22%, transparent), transparent 20%)",
          }}
        />
      </div>
    </div>
  );
}

/** Sign-in layout: dark teal page with the pitch on the left and a floating form card on the right. */
function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <AuthBackdrop />

      <header className="relative z-10 flex items-center justify-between px-5 py-6 sm:px-10">
        <Logo />
        <span className="hidden items-center gap-2 rounded-full border border-sidebar-border bg-sidebar-accent/60 px-3 py-1 text-xs text-sidebar-foreground/80 backdrop-blur sm:flex">
          <span className="h-1.5 w-1.5 rounded-full bg-sidebar-primary motion-safe:animate-pulse" />
          Private team workspace
        </span>
      </header>

      <div className="relative z-10 mx-auto grid w-full max-w-6xl flex-1 items-center gap-12 px-5 pb-12 sm:px-10 lg:grid-cols-[1.1fr_minmax(0,440px)] lg:gap-16">
        <section className="hidden lg:block">
          <p className="mb-4 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-sidebar-primary">
            <Radar className="h-3.5 w-3.5" /> Lead intelligence
          </p>
          <h1 className="font-display text-4xl font-bold leading-[1.1] tracking-tight text-sidebar-accent-foreground xl:text-5xl">
            Find local businesses.
            <br />
            <span className="bg-gradient-to-r from-sidebar-primary to-teal-200 bg-clip-text text-transparent">
              Reach them. Win the deal.
            </span>
          </h1>
          <p className="mt-5 max-w-md text-base text-sidebar-foreground/75">
            The ClickMasters workspace for collecting leads and turning them into customers.
          </p>
          <ul className="mt-10 grid max-w-xl grid-cols-2 gap-3">
            {FEATURES.map((f) => (
              <li
                key={f.title}
                className="rounded-xl border border-sidebar-border bg-sidebar-accent/40 p-4 backdrop-blur-sm transition-colors hover:bg-sidebar-accent/70"
              >
                <span className="mb-3 flex h-8 w-8 items-center justify-center rounded-lg bg-sidebar-primary/15 text-sidebar-primary">
                  <f.icon className="h-4 w-4" />
                </span>
                <span className="block text-sm font-semibold text-sidebar-accent-foreground">
                  {f.title}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-sidebar-foreground/65">
                  {f.text}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <main className="mx-auto w-full max-w-[440px]">
          <div className="rounded-2xl border border-white/10 bg-card p-7 text-card-foreground shadow-2xl shadow-black/40 sm:p-9">
            <div className="mb-7 space-y-1.5">
              <h2 className="font-display text-2xl font-bold tracking-tight sm:text-[1.75rem]">
                {title}
              </h2>
              <p className="text-sm text-muted-foreground">{description}</p>
            </div>
            {children}
          </div>
          <p className="mt-5 flex items-center justify-center gap-2 text-xs text-sidebar-foreground/55">
            <ShieldCheck className="h-3.5 w-3.5" /> Accounts are created by your workspace admin.
          </p>
        </main>
      </div>
    </div>
  );
}

export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  invalid,
  placeholder,
  large = false,
  onCapsLock,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  invalid?: boolean;
  placeholder?: string;
  /** Taller field with a lock icon (sign-in screens). */
  large?: boolean;
  /** Called with whether Caps Lock is on, as the user types. */
  onCapsLock?: (on: boolean) => void;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      {large && (
        <LockKeyhole className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      )}
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyUp={(e) => onCapsLock?.(e.getModifierState("CapsLock"))}
        onBlur={() => onCapsLock?.(false)}
        autoComplete={autoComplete}
        aria-invalid={invalid}
        placeholder={placeholder}
        className={large ? "h-11 pl-10 pr-11" : "pr-10"}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className={`absolute top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${large ? "right-3" : "right-2"}`}
        aria-label={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

/** Rough strength hint shown under new-password fields (the server enforces the real rules). */
export function PasswordHint({ password }: { password: string }) {
  if (!password)
    return (
      <p className="text-xs text-muted-foreground">
        At least 8 characters. A short sentence is easy to remember.
      </p>
    );
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) score++;
  const [label, color] =
    password.length < 8
      ? ["Too short", "bg-destructive"]
      : score <= 2
        ? ["Okay", "bg-warning"]
        : ["Strong", "bg-success"];
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-1.5 flex-1 gap-1">
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={`flex-1 rounded-full ${i < Math.max(1, score) ? color : "bg-muted"}`}
          />
        ))}
      </div>
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

function FieldError({ message }: { message: string | undefined }) {
  return message ? <p className="text-xs text-destructive">{message}</p> : null;
}

function FormAlert({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {message}
    </p>
  );
}

function useAuthSubmit() {
  const qc = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(action: () => Promise<unknown>) {
    setBusy(true);
    setErrors({});
    setMessage(null);
    try {
      await action();
      await resetForNewUser(qc);
    } catch (err) {
      if (err instanceof ApiError && err.errors) setErrors(err.errors);
      setMessage(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }
  return { submit, errors, busy, message };
}

function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [capsLock, setCapsLock] = useState(false);
  const { submit, busy, message } = useAuthSubmit();

  return (
    <AuthShell title="Welcome back" description="Sign in to ClickMasters Lead Finder.">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(() => api.login({ email, password, remember }));
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="login-email">Email</Label>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="login-email"
              type="email"
              autoComplete="username"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11 pl-10"
              autoFocus
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="login-password">Password</Label>
          <PasswordInput
            id="login-password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            placeholder="Your password"
            large
            onCapsLock={setCapsLock}
          />
          {capsLock && (
            <p className="flex items-center gap-1.5 text-xs text-warning-foreground">
              <AlertCircle className="h-3.5 w-3.5" /> Caps Lock is on
            </p>
          )}
        </div>
        <Label className="flex cursor-pointer items-center gap-2.5 text-sm font-normal text-muted-foreground">
          <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
          Keep me signed in on this device
        </Label>
        {message && <FormAlert message={message} />}
        <Button
          type="submit"
          className="h-11 w-full text-[15px]"
          disabled={busy || !email || !password}
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Signing in…
            </>
          ) : (
            <>
              Sign in <ArrowRight className="h-4 w-4" />
            </>
          )}
        </Button>
      </form>
      <div className="mt-8 space-y-2 border-t border-border pt-6 text-center text-xs text-muted-foreground">
        <p>
          New here or forgot your password? Your workspace admin creates accounts and resets
          passwords.
        </p>
        <p className="flex items-center justify-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5" /> Activity is recorded for security and performance
          reviews.
        </p>
      </div>
    </AuthShell>
  );
}

/** Shown until the server administrator creates the first admin account. No one can sign up here. */
function NotInitializedScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <AuthShell
      title="Workspace not set up yet"
      description="There are no accounts yet. The first admin account is created on the server, not from this page."
    >
      <div className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          On the computer running the backend, open a terminal in the backend folder and run:
        </p>
        <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">
          npm run admin -- create
        </pre>
        <p className="text-muted-foreground">
          Then sign in here with that account and add your staff from the Team page.
        </p>
        <Button className="h-11 w-full" variant="outline" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" /> I've created it — continue
        </Button>
      </div>
    </AuthShell>
  );
}

function ForcedPasswordScreen({ name }: { name: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const { submit, errors, busy, message } = useAuthSubmit();
  const signOut = useSignOut();
  const mismatch = !!confirm && confirm !== next;

  return (
    <AuthShell
      title={`Welcome, ${name.split(" ")[0]}`}
      description="You signed in with a temporary password. Choose your own to continue."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (mismatch) return;
          void submit(async () => {
            await api.changePassword({ currentPassword: current, newPassword: next });
            toast.success("Password updated.");
          });
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="forced-current">Temporary password</Label>
          <PasswordInput
            id="forced-current"
            value={current}
            onChange={setCurrent}
            autoComplete="current-password"
            invalid={!!errors["currentPassword"]}
            large
          />
          <FieldError message={errors["currentPassword"]} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="forced-new">New password</Label>
          <PasswordInput
            id="forced-new"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            invalid={!!errors["newPassword"]}
            large
          />
          <PasswordHint password={next} />
          <FieldError message={errors["newPassword"]} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="forced-confirm">Confirm new password</Label>
          <PasswordInput
            id="forced-confirm"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
            invalid={mismatch}
            large
          />
          <FieldError message={mismatch ? "Passwords don't match." : undefined} />
        </div>
        {message && !Object.keys(errors).length && <FormAlert message={message} />}
        <Button
          type="submit"
          className="h-11 w-full text-[15px]"
          disabled={busy || !current || !next || mismatch}
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save and continue
        </Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => void signOut()}>
          Sign out
        </Button>
      </form>
    </AuthShell>
  );
}
