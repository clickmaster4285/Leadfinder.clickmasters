import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Ban, Loader2, Plus, Server, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AdminOnly } from "@/components/AdminOnly";
import { EmptyState } from "@/components/EmptyState";
import { SenderCard, SenderDialog } from "@/components/MailboxSettings";
import { queryKeys, useSenders, useSuppressions } from "@/hooks/queries";
import { api } from "@/lib/api";
import { relativeTime } from "@/utils/format";
import type { Sender } from "@/types";

export const Route = createFileRoute("/email-setup")({
  head: () => ({
    meta: [
      { title: "Email setup — ClickMasters Lead Finder" },
      { name: "description", content: "Sender accounts and the do-not-email list." },
    ],
  }),
  component: () => (
    <AdminOnly>
      <EmailSetupPage />
    </AdminOnly>
  ),
});

function EmailSetupPage() {
  const { data: senders, isPending } = useSenders();
  const [editing, setEditing] = useState<Sender | "new" | null>(null);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold">Email setup</h2>
          <p className="text-sm text-muted-foreground">
            Team mailboxes anyone can send campaigns from, plus the personal mailboxes staff
            connected on their account page. Emails go out through your own provider, so replies
            land in your inbox.
          </p>
        </div>
        <Button onClick={() => setEditing("new")}>
          <Plus className="h-4 w-4" /> Add team mailbox
        </Button>
      </div>

      {isPending ? (
        <div className="flex justify-center py-12 text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : !senders?.length ? (
        <EmptyState
          icon={Server}
          title="No sender accounts yet"
          description="Connect a Gmail, Outlook, Zoho or custom-domain mailbox to start sending campaigns."
          action={
            <Button onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" /> Add team mailbox
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {senders.map((s) => (
            <SenderCard key={s.id} sender={s} onEdit={() => setEditing(s)} showOwner />
          ))}
        </div>
      )}

      <SuppressionCard />

      <SenderDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        sender={editing === "new" ? null : editing}
      />
    </div>
  );
}

function SuppressionCard() {
  const qc = useQueryClient();
  const { data: list = [] } = useSuppressions();
  const [input, setInput] = useState("");

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.suppressions });

  async function add() {
    const emails = input.split(/[\s,;]+/).filter(Boolean);
    if (!emails.length) return;
    try {
      const { added } = await api.addSuppressions(emails);
      toast.success(`${added} address${added === 1 ? "" : "es"} added to the do-not-email list.`);
      setInput("");
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add.");
    }
  }

  async function remove(email: string) {
    try {
      await api.removeSuppression(email);
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove.");
    }
  }

  return (
    <Card className="card-shadow rounded-xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-display text-base font-semibold">
          <Ban className="h-4 w-4" /> Do-not-email list
        </CardTitle>
        <CardDescription>
          Campaigns never email these addresses. Add anyone who replies “unsubscribe” or “stop”.
          Addresses that hard-bounce are added automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste one or more email addresses"
          />
          <Button type="submit" variant="outline" disabled={!input.trim()}>
            Add
          </Button>
        </form>
        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground">The list is empty.</p>
        ) : (
          <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {list.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{s.email}</span>
                <Badge variant="outline" className="text-[11px]">
                  {s.reason}
                </Badge>
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  {relativeTime(s.createdAt)}
                </span>
                <button
                  onClick={() => remove(s.email)}
                  aria-label={`Remove ${s.email}`}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

