import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, MailCheck, MoreHorizontal, Pencil, Reply, Send, Trash2, UserRound, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { queryKeys } from "@/hooks/queries";
import { ApiError, api } from "@/lib/api";
import { relativeTime } from "@/utils/format";
import type { Sender, SenderInput } from "@/types";

/**
 * Connecting a mailbox (SMTP for sending, IMAP for reply tracking).
 * Used on Email setup (admins: team mailboxes) and My account (everyone: their own mailbox).
 */

/** Common providers: picking one fills in the server settings. */
const PRESETS: { label: string; host: string; port: number; secure: boolean; hint: string; imapHost?: string }[] = [
  {
    label: "Gmail / Google Workspace",
    host: "smtp.gmail.com",
    imapHost: "imap.gmail.com",
    port: 465,
    secure: true,
    hint: "Turn on 2-Step Verification, then create an App Password (Google Account → Security → App passwords) and paste it as the password.",
  },
  {
    label: "Outlook / Microsoft 365",
    host: "smtp.office365.com",
    imapHost: "outlook.office365.com",
    port: 587,
    secure: false,
    hint: "Your admin may need to enable “Authenticated SMTP” for the mailbox.",
  },
  {
    label: "Zoho Mail",
    host: "smtp.zoho.com",
    imapHost: "imap.zoho.com",
    port: 465,
    secure: true,
    hint: "Use an app-specific password if two-factor login is on.",
  },
  {
    label: "Yahoo Mail",
    host: "smtp.mail.yahoo.com",
    imapHost: "imap.mail.yahoo.com",
    port: 465,
    secure: true,
    hint: "Generate an app password in Yahoo Account Security.",
  },
  {
    label: "Other / cPanel / custom domain",
    host: "",
    port: 587,
    secure: false,
    hint: "Find the SMTP details in your hosting or email provider's settings.",
  },
];

const EMPTY: SenderInput = {
  label: "",
  fromName: "",
  fromEmail: "",
  replyTo: null,
  host: "",
  port: 587,
  secure: false,
  username: "",
  password: "",
  signature: "",
  dailyLimit: 200,
  imap: { enabled: true, host: "", port: 993, secure: true, username: "", password: "" },
};

export function SenderCard({
  sender,
  onEdit,
  showOwner = false,
}: {
  sender: Sender;
  onEdit: () => void;
  /** Show whose mailbox it is (the admin overview lists everyone's). */
  showOwner?: boolean;
}) {
  const qc = useQueryClient();
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [checking, setChecking] = useState(false);

  async function checkInbox() {
    setChecking(true);
    try {
      const r = await api.testImap(sender.id);
      toast.success(
        `Inbox connected — checked ${r.checked} new message${r.checked === 1 ? "" : "s"}: ${r.reply} replies, ${r.unsubscribe} unsubscribes, ${r.bounce} bounces.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not connect to the inbox.");
    } finally {
      setChecking(false);
      void qc.invalidateQueries({ queryKey: queryKeys.senders });
    }
  }

  async function test() {
    setTesting(true);
    try {
      const { to } = await api.testSender(sender.id, testTo.trim() || sender.fromEmail);
      toast.success(`Test email sent to ${to}. Check that inbox (and spam).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Test failed.");
    } finally {
      setTesting(false);
    }
  }

  async function remove() {
    try {
      await api.deleteSender(sender.id);
      toast.success("Sender removed.");
      void qc.invalidateQueries({ queryKey: queryKeys.senders });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setConfirmDelete(false);
    }
  }

  return (
    <Card className="card-shadow rounded-xl">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="truncate font-display text-base font-semibold">
            {sender.label}
          </CardTitle>
          <CardDescription className="truncate">
            {sender.fromName} &lt;{sender.fromEmail}&gt;
          </CardDescription>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Sender actions">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onEdit}>
              <Pencil className="h-4 w-4" /> Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="h-4 w-4" /> Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {showOwner &&
            (sender.ownerId ? (
              <Badge variant="outline" title={sender.owner?.email}>
                <UserRound className="mr-1 h-3 w-3" />
                {sender.owner ? `${sender.owner.name}'s mailbox` : "Personal (removed user)"}
              </Badge>
            ) : (
              <Badge variant="outline">
                <Users className="mr-1 h-3 w-3" /> Team mailbox
              </Badge>
            ))}
          <Badge variant="secondary">
            {sender.host}:{sender.port} {sender.secure ? "SSL" : "STARTTLS"}
          </Badge>
          <Badge variant="secondary">{sender.dailyLimit}/day max</Badge>
          {sender.replyTo && <Badge variant="secondary">Replies → {sender.replyTo}</Badge>}
        </div>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs">
          {sender.imap?.enabled ? (
            <span className={sender.imapState?.lastError ? "text-destructive" : "text-muted-foreground"}>
              <Reply className="mr-1 inline h-3.5 w-3.5" />
              {sender.imapState?.lastError
                ? `Reply tracking: ${sender.imapState.lastError}`
                : sender.imapState?.lastCheckedAt
                  ? `Reply tracking on · inbox checked ${relativeTime(sender.imapState.lastCheckedAt)}`
                  : "Reply tracking on · first check within a few minutes"}
            </span>
          ) : (
            <span className="text-muted-foreground">Reply tracking off — replies won't stop follow-ups automatically.</span>
          )}
          {sender.imap?.enabled && (
            <Button size="sm" variant="ghost" className="h-7 shrink-0 text-xs" onClick={checkInbox} disabled={checking}>
              {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Check now"}
            </Button>
          )}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void test();
          }}
        >
          <Input
            value={testTo}
            onChange={(e) => setTestTo(e.target.value)}
            placeholder={`Send test to ${sender.fromEmail}`}
            type="email"
            className="h-8"
          />
          <Button type="submit" size="sm" variant="outline" disabled={testing}>
            {testing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <MailCheck className="h-4 w-4" />
            )}{" "}
            Test
          </Button>
        </form>
      </CardContent>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Remove this sender?"
        description="Draft and paused campaigns using it will need another sender before they can send."
        confirmLabel="Remove"
        onConfirm={remove}
      />
    </Card>
  );
}

export function SenderDialog({
  open,
  onOpenChange,
  sender,
  personal = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sender: Sender | null;
  /** Adds the mailbox as the signed-in user's own instead of a team mailbox. */
  personal?: boolean;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<SenderInput>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [preset, setPreset] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setPreset(null);
    setDraft(
      sender
        ? {
            ...sender,
            password: "",
            imap: {
              enabled: sender.imap?.enabled ?? false,
              host: sender.imap?.host ?? "",
              port: sender.imap?.port ?? 993,
              secure: sender.imap?.secure ?? true,
              username: sender.imap?.username ?? "",
              password: "",
            },
          }
        : EMPTY,
    );
  }, [open, sender]);

  const set = <K extends keyof SenderInput>(key: K, value: SenderInput[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const hint = PRESETS.find((p) => p.label === preset)?.hint;

  async function save() {
    setSaving(true);
    try {
      const input = { ...draft, username: draft.username || draft.fromEmail };
      if (sender) await api.updateSender(sender.id, input);
      else await api.createSender({ ...input, personal });
      toast.success(
        sender ? "Mailbox updated." : "Mailbox connected. Send a test to check it works.",
      );
      void qc.invalidateQueries({ queryKey: queryKeys.senders });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.errors) setErrors(err.errors);
      toast.error(err instanceof Error ? err.message : "Could not save the sender.");
    } finally {
      setSaving(false);
    }
  }

  const field = (
    key: keyof SenderInput,
    label: string,
    props: React.ComponentProps<typeof Input> = {},
  ) => (
    <div className="space-y-1.5">
      <Label htmlFor={`sender-${key}`}>{label}</Label>
      <Input
        id={`sender-${key}`}
        value={(draft[key] as string | number | null) ?? ""}
        onChange={(e) =>
          set(key, (props.type === "number" ? Number(e.target.value) : e.target.value) as never)
        }
        aria-invalid={!!errors[key]}
        {...props}
      />
      {errors[key] && <p className="text-xs text-destructive">{errors[key]}</p>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-display">
            {sender ? "Edit mailbox" : personal ? "Connect your mailbox" : "Add a team mailbox"}
          </DialogTitle>
          <DialogDescription>
            {personal || sender?.ownerId
              ? "Your campaigns can send from this mailbox and replies land in its inbox. Only you and admins can use it."
              : "SMTP details of a mailbox everyone on the team can send campaigns from."}
          </DialogDescription>
        </DialogHeader>
        <form
          id="sender-form"
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!sender && (
            <div className="space-y-2">
              <Label>Provider</Label>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <Button
                    key={p.label}
                    type="button"
                    size="sm"
                    variant={preset === p.label ? "default" : "outline"}
                    onClick={() => {
                      setPreset(p.label);
                      setDraft((d) => ({
                        ...d,
                        host: p.host,
                        port: p.port,
                        secure: p.secure,
                        imap: { ...(d.imap ?? EMPTY.imap!), host: p.imapHost ?? "" },
                      }));
                    }}
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              {hint && (
                <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                  {hint}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {field("fromName", "From name *", { placeholder: "e.g. Ali from Tekeye" })}
            {field("fromEmail", "From email *", {
              type: "email",
              placeholder: "ali@yourdomain.com",
            })}
            {field("replyTo", "Reply-to (optional)", {
              type: "email",
              placeholder: "Defaults to the from email",
            })}
            {field("label", "Label (optional)", { placeholder: "e.g. Sales mailbox" })}
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-border pt-4 sm:grid-cols-[1fr_8rem]">
            {field("host", "SMTP server *", { placeholder: "smtp.yourprovider.com" })}
            {field("port", "Port *", { type: "number", min: 1, max: 65535 })}
            {field("username", "Username", { placeholder: "Usually your full email address" })}
            <div className="space-y-1.5">
              <Label htmlFor="sender-password">{sender ? "Password" : "Password *"}</Label>
              <Input
                id="sender-password"
                type="password"
                autoComplete="new-password"
                value={draft.password ?? ""}
                onChange={(e) => set("password", e.target.value)}
                placeholder={
                  sender?.hasPassword ? "Saved — leave empty to keep" : "Password or app password"
                }
                aria-invalid={!!errors["password"]}
              />
              {errors["password"] && (
                <p className="text-xs text-destructive">{errors["password"]}</p>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 sm:col-span-2">
              <div>
                <p className="text-sm font-medium">Use SSL/TLS from the start</p>
                <p className="text-xs text-muted-foreground">
                  On for port 465. Off for 587/25, which upgrade with STARTTLS.
                </p>
              </div>
              <Switch checked={draft.secure} onCheckedChange={(v) => set("secure", v)} />
            </div>
          </div>

          <ReplyTrackingFields
            imap={draft.imap ?? EMPTY.imap!}
            hasSavedPassword={!!sender?.imap?.hasPassword}
            onChange={(imap) => set("imap", imap)}
          />

          <div className="grid grid-cols-1 gap-4 border-t border-border pt-4 sm:grid-cols-[1fr_10rem]">
            <div className="space-y-1.5">
              <Label htmlFor="sender-signature">Signature</Label>
              <Textarea
                id="sender-signature"
                rows={4}
                value={draft.signature}
                onChange={(e) => set("signature", e.target.value)}
                placeholder={"Ali Khan\nTekeye Digital\n+92 300 0000000"}
              />
              <p className="text-xs text-muted-foreground">
                Added to the end of every email (or wherever you put {"{{signature}}"}).
              </p>
            </div>
            {field("dailyLimit", "Daily limit", { type: "number", min: 1, max: 10000 })}
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="sender-form" disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {sender ? "Save" : "Connect mailbox"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ImapDraft = NonNullable<SenderInput["imap"]>;

/** IMAP settings: lets LeadFinder read the inbox to spot replies, unsubscribes and bounces. */
function ReplyTrackingFields({
  imap,
  hasSavedPassword,
  onChange,
}: {
  imap: ImapDraft;
  hasSavedPassword: boolean;
  onChange: (imap: ImapDraft) => void;
}) {
  const set = <K extends keyof ImapDraft>(key: K, value: ImapDraft[K]) => onChange({ ...imap, [key]: value });
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Reply tracking</p>
          <p className="text-xs text-muted-foreground">
            Reads this mailbox's inbox (IMAP) every few minutes. Replies are logged on the lead and stop follow-ups; “unsubscribe” replies
            and bounces go on the do-not-email list.
          </p>
        </div>
        <Switch checked={imap.enabled} onCheckedChange={(v) => set("enabled", v)} />
      </div>
      {imap.enabled && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
          <div className="space-y-1.5">
            <Label htmlFor="imap-host">IMAP server</Label>
            <Input id="imap-host" value={imap.host} onChange={(e) => set("host", e.target.value)} placeholder="Worked out from the SMTP server" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="imap-port">Port</Label>
            <Input id="imap-port" type="number" value={imap.port} onChange={(e) => set("port", Number(e.target.value) || 993)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="imap-user">Username</Label>
            <Input id="imap-user" value={imap.username} onChange={(e) => set("username", e.target.value)} placeholder="Same as SMTP" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="imap-pass">Password</Label>
            <Input
              id="imap-pass"
              type="password"
              autoComplete="new-password"
              value={imap.password ?? ""}
              onChange={(e) => set("password", e.target.value)}
              placeholder={hasSavedPassword ? "Saved — leave empty to keep" : "Same as SMTP"}
            />
          </div>
          <p className="text-[11px] text-muted-foreground sm:col-span-2">
            Gmail, Outlook, Zoho and Yahoo use the same login (or app password) for sending and reading — leave these empty. In Gmail,
            make sure IMAP is enabled (Settings → Forwarding and POP/IMAP).
          </p>
        </div>
      )}
    </div>
  );
}
