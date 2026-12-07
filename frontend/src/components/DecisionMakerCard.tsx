import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BriefcaseBusiness, Building2, Linkedin, Loader2, Mail, Star, User, UserSearch, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DetailRow, copyText } from "@/components/DetailRow";
import { queryKeys } from "@/hooks/queries";
import { api } from "@/lib/api";
import { formatNumber } from "@/utils/format";
import type { Lead } from "@/types";

/** The CEO / founder / owner and the company's LinkedIn details, found through Google search. */
export function DecisionMakerCard({ lead }: { lead: Lead }) {
  const qc = useQueryClient();
  const [starting, setStarting] = useState(false);
  const person = lead.decisionMaker;
  const company = lead.companyInfo;

  async function lookUp() {
    setStarting(true);
    try {
      await api.startEnrich({ ids: [lead.id], website: false, google: false, people: true, onlyMissing: false });
      toast.success("Looking up the decision maker on LinkedIn. Results appear here when it's done.");
      void qc.invalidateQueries({ queryKey: queryKeys.enrich });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the lookup.");
    } finally {
      setStarting(false);
    }
  }

  const reputation =
    lead.rating != null
      ? `${lead.rating.toFixed(1)} ★ on Google${lead.reviewCount != null ? ` (${formatNumber(lead.reviewCount)} reviews)` : ""}`
      : null;

  return (
    <Card className="card-shadow rounded-xl">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="font-display text-base font-semibold">Decision maker</CardTitle>
        <Button size="sm" variant="outline" onClick={lookUp} disabled={starting}>
          {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserSearch className="h-4 w-4" />}
          {lead.peopleCheckedAt ? "Look up again" : "Find on LinkedIn"}
        </Button>
      </CardHeader>
      <CardContent className="divide-y divide-border">
        {!lead.peopleCheckedAt && !person ? (
          <p className="pb-2 text-sm text-muted-foreground">
            Not looked up yet. Finds the CEO, founder, owner or principal on LinkedIn, plus the company's
            industry and size.
          </p>
        ) : (
          <>
            <DetailRow
              icon={User}
              label={person?.title ? `Name · ${person.title}` : "Name"}
              value={person?.name}
            />
            <DetailRow icon={Linkedin} label="LinkedIn profile" value={person?.linkedin} href={person?.linkedin ?? undefined} />
            {person?.email ? (
              <DetailRow icon={Mail} label="Email" value={person.email} href={`mailto:${person.email}`} />
            ) : person?.emailGuesses?.length ? (
              <div className="flex items-start gap-3 py-2.5">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">Likely email (a guess, not verified)</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {person.emailGuesses.map((e) => (
                      <button
                        key={e}
                        type="button"
                        onClick={() => copyText(e, "Email")}
                        className="rounded-md border border-border px-2 py-0.5 text-xs font-medium hover:border-primary hover:text-primary"
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
            <DetailRow icon={BriefcaseBusiness} label="Industry (LinkedIn)" value={company?.industry ?? lead.category} />
            <DetailRow icon={UsersRound} label="Company size" value={company?.size} />
            <DetailRow
              icon={Building2}
              label={company?.followers ? `LinkedIn company page · ${company.followers} followers` : "LinkedIn company page"}
              value={company?.linkedin}
              href={company?.linkedin ?? undefined}
            />
            <DetailRow icon={Star} label="Reputation" value={reputation} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
