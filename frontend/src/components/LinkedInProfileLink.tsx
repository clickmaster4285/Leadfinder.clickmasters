import { Linkedin } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Lead } from "@/types";

/** The contact person's LinkedIn profile (from a LinkedIn search or "Find CEO"), if known. */
export const linkedinProfileOf = (lead: Pick<Lead, "decisionMaker">) => lead.decisionMaker?.linkedin ?? null;

/**
 * A small "LinkedIn" link to the contact's profile. A button rather than an <a>, so it also works inside
 * rows and cards that are themselves links to the lead.
 */
export function LinkedInProfileLink({ lead, className }: { lead: Pick<Lead, "decisionMaker">; className?: string }) {
  const url = linkedinProfileOf(lead);
  if (!url) return null;
  // Profiles Google didn't reveal the exact link for open a LinkedIn people search instead.
  const exact = /linkedin\.com\/in\//.test(url);
  return (
    <button
      type="button"
      title={exact ? `Open ${lead.decisionMaker?.name ?? "the contact"}'s LinkedIn profile` : "Search LinkedIn for this person"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        window.open(url, "_blank", "noopener,noreferrer");
      }}
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-sky-700 hover:bg-sky-500/10 hover:underline dark:text-sky-300",
        className,
      )}
    >
      <Linkedin className="h-3 w-3" />
      {exact ? "Profile" : "Find on LinkedIn"}
    </button>
  );
}
