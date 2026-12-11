import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Community scorecard entry — the fallback when a course has no usable
 * scorecard data. A modal asks the user to fill in the paper card, guided
 * front nine then back nine, par and handicap per hole. On save, POST
 * /api/courses/manual locks it in for every future game on the course.
 *
 * (Photo reading exists on the server via /api/courses/photo-read + FAL_KEY
 * and can be re-surfaced later; per product decision Dec 2026 the launch UX
 * is manual-only.)
 */

type Props = {
  open: boolean;
  courseName: string;
  city?: string;
  state?: string;
  /** Apply the confirmed card to the parent setup state (pars + hcp grids). */
  onConfirmed: (pars: number[], hcpRanks: number[]) => void;
  onClose: () => void;
};

export function ScorecardManualEntry({ open, courseName, city, state, onConfirmed, onClose }: Props) {
  const { toast } = useToast();
  // steps: 0 front nine (par + handicaps), 1 back nine, 2 review, 3 saved
  const [step, setStep] = useState(0);
  const [pars, setPars] = useState<number[]>(Array(18).fill(0));
  const [hcps, setHcps] = useState<number[]>(Array(18).fill(0));
  const [saving, setSaving] = useState(false);

  const half = step === 0 ? 0 : 1; // which nine is on screen
  const front9 = pars.slice(0, 9).reduce((a, b) => a + b, 0);
  const back9 = pars.slice(9).reduce((a, b) => a + b, 0);
  const total = front9 + back9;

  const present = new Set(hcps.filter((h) => h >= 1 && h <= 18));
  const missing = Array.from({ length: 18 }, (_, i) => i + 1).filter((r) => !present.has(r));
  const hcpValid = missing.length === 0;

  const nineComplete = () =>
    pars.slice(half * 9, half * 9 + 9).every((p) => p > 0) &&
    hcps.slice(half * 9, half * 9 + 9).every((h) => h >= 1 && h <= 18);

  const setPar = (idx: number, v: number) => {
    const next = [...pars];
    next[idx] = v;
    setPars(next);
  };
  const setHcp = (idx: number, v: number) => {
    const next = [...hcps];
    next[idx] = v;
    setHcps(next);
  };
  const badPars = pars.filter((p) => p > 0 && (p < 3 || p > 6)).length;

  const confirm = async () => {
    if (pars.some((p) => p < 3 || p > 6)) {
      toast({
        title: "Some pars don't look right",
        description: "Par is 3, 4, or 5 per hole — check the highlighted step and fix any odd values.",
        variant: "destructive",
      });
      return;
    }
    if (!hcpValid) {
      toast({
        title: "Handicap ranks not complete",
        description: `Every hole needs a rank from 1 to 18, each used once. Still missing: ${missing.join(", ")}.`,
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      await apiRequest("POST", "/api/courses/manual", { courseName, city, state, pars, hcpRanks: hcps });
      onConfirmed(pars, hcps);
      setStep(3);
    } catch (err: any) {
      toast({ title: "Couldn't save the card", description: err?.message || "Check the numbers and try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const restart = () => {
    setStep(0);
    setPars(Array(18).fill(4));
    setHcps(Array(18).fill(0));
  };

  // Auto-advance entry: each input selects on focus (typing overwrites), and a
  // completed value jumps to the next hole. Par row runs 1-9 then the handicap row.
  // Handicap "1" waits ~800ms for a possible second digit (10-18) before advancing.
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fieldId = (kind: "par" | "hcp", idx: number) => `${kind}-${idx}`;
  const nextField = (k: "par" | "hcp", idx: number): string | null => {
    const last = half * 9 + 8;
    if (k === "par") {
      return idx < last ? `par-${idx + 1}` : `hcp-${half * 9}`; // end of par row drops to handicaps
    }
    return idx < last ? `hcp-${idx + 1}` : null;
  };
  const goNext = (id: string | null) => {
    if (!id) return;
    const el = inputRefs.current[id];
    if (el) {
      el.focus();
      el.select();
    }
  };

  const handleEntry = (kind: "par" | "hcp", idx: number, raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    const v = parseInt(digits || "0");
    if (kind === "par") {
      if (v > 0) setPar(idx, v);
    } else {
      if (v > 0) setHcp(idx, v);
    }
    const id = fieldId(kind, idx);
    if (advanceTimer.current) {
      clearTimeout(advanceTimer.current);
      advanceTimer.current = null;
    }
    if (v === 0 || digits === "") return; // cleared — stay put
    const nx = nextField(kind, idx);
    if (kind === "par" || v >= 10 || (v >= 2 && v <= 9)) {
      goNext(nx);
    } else if (v === 1) {
      // handicap "1" may be the start of 10-18: give it a beat before moving on
      advanceTimer.current = setTimeout(() => goNext(nx), 800);
    }
  };

  const row = (rowKind: "par" | "hcp", start: number) => (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <p className="text-xs font-semibold text-gray-600 dark:text-gray-400 uppercase tracking-wide">
          {rowKind === "par" ? "Par" : "Handicap"}
        </p>
        <p className="text-[10px] text-gray-400">{rowKind === "par" ? "3, 4 or 5" : "1 = hardest hole"}</p>
      </div>
      <div className="grid grid-cols-9 gap-1">
        {Array.from({ length: 9 }, (_, i) => {
          const idx = start + i;
          const value = rowKind === "par" ? pars[idx] : hcps[idx];
          return (
            <div key={rowKind + idx} className="text-center">
              <p className="text-xs text-gray-400 mb-1">{idx + 1}</p>
              <input
                ref={(el) => { inputRefs.current[fieldId(rowKind, idx)] = el; }}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                value={value || ""}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => handleEntry(rowKind, idx, e.target.value)}
                className="w-full text-center p-1 text-sm h-9 rounded-md border border-input bg-transparent px-1 py-1 shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && step !== 3) onClose(); }}>
      <DialogContent className="max-w-md">
        {step === 3 ? (
          <div className="py-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-8 h-8 text-green-600 shrink-0" />
              <div>
                <DialogTitle className="text-lg">{courseName} is on file</DialogTitle>
                <DialogDescription className="mt-1">
                  Card saved — par {total}, 18 handicap ranks. Every future group at this course starts
                  with the card already filled in. Thank you.
                </DialogDescription>
              </div>
            </div>
            <DialogFooter className="mt-5">
              <Button onClick={onClose}>Start playing</Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {step === 0 ? "We don't have this scorecard" : step === 1 ? "Now the back nine" : "Almost done"}
              </DialogTitle>
              <DialogDescription>
                {step === 0
                  ? `Please take a moment to fill it in for ${courseName}. Front nine from the paper card: pars first, then handicaps.`
                  : step === 1
                  ? "Holes 10 through 18, same two rows."
                  : "Check the totals against the card, then save. This is the only time anyone has to do this."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-5 py-2">
              {step < 2 && (
                <>
                  {row("par", half * 9)}
                  {row("hcp", half * 9)}
                </>
              )}

              {step === 2 && (
                <>
                  <div className="flex items-center justify-between text-sm bg-gray-50 dark:bg-gray-800 rounded-md px-3 py-2.5">
                    <span className="text-gray-500">Front 9</span>
                    <b className={front9 >= 32 && front9 <= 38 ? "text-gray-700 dark:text-gray-300" : "text-amber-600"}>
                      par {front9}
                    </b>
                    <span className="text-gray-400">·</span>
                    <span className="text-gray-500">HCP</span>
                    <span className="text-gray-600 dark:text-gray-400 text-xs">
                      {hcps.slice(0, 9).join(" ")}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm bg-gray-50 dark:bg-gray-800 rounded-md px-3 py-2.5">
                    <span className="text-gray-500">Back 9</span>
                    <b className={back9 >= 32 && back9 <= 38 ? "text-gray-700 dark:text-gray-300" : "text-amber-600"}>
                      par {back9}
                    </b>
                    <span className="text-gray-400">·</span>
                    <span className="text-gray-500">HCP</span>
                    <span className="text-gray-600 dark:text-gray-400 text-xs">
                      {hcps.slice(9).join(" ")}
                    </span>
                  </div>
                  <div className="flex items-center justify-center text-sm">
                    <span className="text-gray-500">Total par</span>
                    <b className={`ml-2 ${total >= 68 && total <= 72 ? "text-green-600" : "text-amber-600"}`}>{total}</b>
                  </div>
                  {badPars > 0 && (
                    <p className="text-xs text-amber-600 text-center">
                      {badPars} hole{badPars > 1 ? "s" : ""} with par outside 3-5 — check against the card.
                    </p>
                  )}
                  {!hcpValid && (
                    <p className="text-xs text-amber-600 text-center">
                      Missing handicap numbers: {missing.join(", ")}
                    </p>
                  )}
                </>
              )}
            </div>

            <DialogFooter className="gap-2 sm:justify-between">
              {step === 0 ? (
                <>
                  <Button variant="ghost" onClick={onClose}>Not now</Button>
                  <Button onClick={() => setStep(1)} disabled={!nineComplete()}>
                    Next: back nine <ChevronRight className="w-4 h-4 ml-1" />
                  </Button>
                </>
              ) : step === 1 ? (
                <>
                  <Button variant="ghost" onClick={() => setStep(0)}>
                    <ChevronLeft className="w-4 h-4 mr-1" /> Back
                  </Button>
                  <Button onClick={() => setStep(2)} disabled={!nineComplete()}>
                    Review
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={restart}>Start over</Button>
                  <Button onClick={confirm} disabled={saving || !hcpValid}>
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    {saving ? "Saving…" : "Save this card"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
