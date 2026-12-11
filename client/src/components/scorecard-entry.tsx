import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, ClipboardList, Wand2, RotateCcw } from "lucide-react";

/**
 * Community scorecard manual entry — the fallback when a course has no usable
 * scorecard data. One screen, both rows, smart defaults, live checks: the user
 * with the paper card in hand transcribes it once, and POST /api/courses/manual
 * locks it in for every future game on the course.
 *
 * (Photo reading exists on the server via /api/courses/photo-read + FAL_KEY and
 * can be re-surfaced later; per product decision Dec 2026 the launch UX is
 * manual-only.)
 */

type Props = {
  courseName: string;
  city?: string;
  state?: string;
  /** Apply the confirmed card to the parent setup state (pars + hcp grids). */
  onConfirmed: (pars: number[], hcpRanks: number[]) => void;
  onClose: () => void;
};

/** Sensible default HCP arrangement: harder (higher-par) holes get lower ranks,
 *  ties spread across the two nines like a real card. User corrects from here. */
function autoArrange(pars: number[]): number[] {
  const ranked = Array.from({ length: 18 }, (_, i) => i).sort(
    (a, b) => pars[b] - pars[a] || (a % 2) - (b % 2) || a - b,
  );
  const out = new Array(18).fill(0);
  ranked.forEach((holeIdx, rank0) => {
    out[holeIdx] = rank0 + 1;
  });
  return out;
}

export function ScorecardManualEntry({ courseName, city, state, onConfirmed, onClose }: Props) {
  const { toast } = useToast();
  const [pars, setPars] = useState<number[]>(Array(18).fill(4));
  const [hcps, setHcps] = useState<number[]>(() => autoArrange(Array(18).fill(4)));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const front9 = pars.slice(0, 9).reduce((a, b) => a + b, 0);
  const back9 = pars.slice(9).reduce((a, b) => a + b, 0);
  const total = front9 + back9;

  const present = new Set(hcps.filter((h) => h >= 1 && h <= 18));
  const missing = Array.from({ length: 18 }, (_, i) => i + 1).filter((r) => !present.has(r));
  const duplicates = Array.from(present).filter((r) => hcps.filter((h) => h === r).length > 1);
  const hcpValid = missing.length === 0 && duplicates.length === 0;

  const setPar = (idx: number, v: number) => {
    const next = [...pars];
    next[idx] = Math.min(6, Math.max(3, v));
    setPars(next);
  };

  const confirm = async () => {
    if (!hcpValid) {
      toast({
        title: "Handicap ranks not complete",
        description: `Every hole needs a rank from 1 to 18, each used once.${missing.length ? ` Still missing: ${missing.join(", ")}.` : ""}`,
        variant: "destructive",
      });
      return;
    }
    if (total < 63 || total > 73) {
      toast({
        title: "Total par looks off",
        description: `Your pars add up to ${total}. Most 18-hole courses are par 68 to 72 — double-check against the card.`,
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      await apiRequest("POST", "/api/courses/manual", { courseName, city, state, pars, hcpRanks: hcps });
      onConfirmed(pars, hcps);
      setSaved(true);
    } catch (err: any) {
      toast({ title: "Couldn't save the card", description: err?.message || "Check the numbers and try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (saved) {
    return (
      <div className="mb-5 p-4 border border-green-200 dark:border-green-900 bg-green-50/60 dark:bg-green-950/20 rounded-lg flex items-start gap-2">
        <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 shrink-0" />
        <div>
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{courseName} is on file</p>
          <p className="text-xs text-gray-500 mt-0.5">
            Card saved — par {total}, 18 handicap ranks. Every future group at this course starts with the card
            already filled in. Thank you for adding it.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} className="mt-1 px-0">
            Continue setting up the game
          </Button>
        </div>
      </div>
    );
  }

  const cell = (
    kind: "par" | "hcp",
    value: number,
    idx: number,
    onChange: (v: number) => void,
  ) => (
    <div key={kind + idx} className="text-center">
      <Input
        type="number"
        inputMode="numeric"
        min={kind === "par" ? 3 : 1}
        max={kind === "par" ? 6 : 18}
        value={value || ""}
        onChange={(e) => {
          const parsed = parseInt(e.target.value);
          if (!isNaN(parsed)) onChange(parsed);
        }}
        className="w-full text-center p-1 text-sm h-9"
      />
    </div>
  );

  return (
    <div className="mb-5 p-4 border border-primary-200 dark:border-primary-900 bg-primary-50/50 dark:bg-primary-950/20 rounded-lg space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <ClipboardList className="w-5 h-5 text-primary-600 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
              Be the first to add {courseName}'s card
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
              Copy the par and HCP rows from the paper scorecard — about 30 seconds, once. It saves for every
              future group here, and you can fix anything later from the card.
            </p>
          </div>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Skip
        </Button>
      </div>

      {/* live totals strip */}
      <div className="flex items-center justify-between text-xs bg-white dark:bg-gray-900 rounded-md px-3 py-2 border border-gray-100 dark:border-gray-800">
        <span className="text-gray-500">Front 9: <b className="text-gray-700 dark:text-gray-300">{front9}</b></span>
        <span className="text-gray-500">Back 9: <b className="text-gray-700 dark:text-gray-300">{back9}</b></span>
        <span className="text-gray-500">Total par: <b className={total >= 68 && total <= 72 ? "text-green-600" : "text-amber-600"}>{total}</b></span>
      </div>

      {(["PAR", "HCP"] as const).map((kind) => (
        <div key={kind}>
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">
              {kind === "PAR" ? "Par by hole" : "Handicap rank (1 = hardest hole)"}
            </p>
            {kind === "HCP" && (
              <button
                type="button"
                onClick={() => setHcps(autoArrange(pars))}
                className="text-xs text-primary-600 hover:underline flex items-center gap-1"
              >
                <Wand2 className="w-3 h-3" /> Auto-arrange from pars
              </button>
            )}
            {kind === "PAR" && (
              <button
                type="button"
                onClick={() => { setPars(Array(18).fill(4)); setHcps(autoArrange(Array(18).fill(4))); }}
                className="text-xs text-primary-600 hover:underline flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            )}
          </div>
          {["Front 9", "Back 9"].map((label, half) => (
            <div key={label} className="mb-2">
              <p className="text-[10px] text-gray-400 mb-1">{label}</p>
              <div className="grid grid-cols-9 gap-1">
                {(kind === "PAR" ? pars : hcps).slice(half * 9, half * 9 + 9).map((v, i) => {
                  const idx = i + half * 9;
                  return cell(
                    kind.toLowerCase() as "par" | "hcp",
                    v,
                    idx,
                    (nv) => {
                      if (kind === "PAR") {
                        setPar(idx, nv);
                      } else {
                        const next = [...hcps];
                        next[idx] = nv;
                        setHcps(next);
                      }
                    },
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ))}

      {/* hcp completeness helper */}
      {!hcpValid && (
        <p className="text-xs text-amber-600 flex items-center gap-1.5">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500" />
          {missing.length > 0 && <>Still needed: {missing.join(", ")}</>}
          {missing.length > 0 && duplicates.length > 0 && " · "}
          {duplicates.length > 0 && <>Used twice: {duplicates.join(", ")}</>}
        </p>
      )}

      <div className="flex items-center justify-between">
        <p className="text-[11px] text-gray-400">
          {hcpValid ? "All 18 ranks in — ready when you are." : "Fill or fix the ranks above to save."}
        </p>
        <Button type="button" size="sm" onClick={confirm} disabled={saving || !hcpValid}>
          <CheckCircle2 className="w-4 h-4 mr-1.5" />
          {saving ? "Saving…" : "Save this card"}
        </Button>
      </div>
    </div>
  );
}
