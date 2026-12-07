import { Linkedin, MapPinned } from "lucide-react";
import { cn } from "@/lib/utils";

/** "Map" for Google Maps / Places leads, "LinkedIn" for people found on LinkedIn. Nothing for imports etc. */
export function LeadSourceLabel({ source, className }: { source: string | null | undefined; className?: string }) {
  if (source === "LinkedIn") {
    return (
      <span
        title="Found on LinkedIn (through Google search)"
        className={cn(
          "inline-flex items-center gap-1 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300",
          className,
        )}
      >
        <Linkedin className="h-3 w-3" /> LinkedIn
      </span>
    );
  }
  if (source === "Google Maps" || source === "Google Places API") {
    return (
      <span
        title={`Found on ${source}`}
        className={cn(
          "inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary",
          className,
        )}
      >
        <MapPinned className="h-3 w-3" /> Map
      </span>
    );
  }
  return null;
}
