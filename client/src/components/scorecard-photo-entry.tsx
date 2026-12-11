import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Camera, PencilLine, CheckCircle2, AlertTriangle, RefreshCw } from "lucide-react";

/**
 * Scorecard photo entry — the community fallback when a course has no usable
 * scorecard data. Flow: photo of the paper card → server reads it → review
 * grid pre-filled with the extraction → user confirms or fixes cell by cell
 * → POST /api/courses/manual locks it in for every future game on the course.
 * Nothing is ever saved from the photo alone: the review screen is the gate.
 */

type Props = {
  courseName: string;
  city?: string;
  state?: string;
  /** Apply the confirmed card to the parent setup state (pars + hcp grids). */
  onConfirmed: (pars: number[], hcpRanks: number[]) => void;
  /** Manual path: expand the parent's existing par/hcp editors instead. */
  onManualEntry: () => void;
  onClose: () => void;
};

type Read = {
  pars: (number | null)[];
  handicaps: (number | null)[];
  complete: boolean;
};

const EMPTY_PAR = 4;

export function ScorecardPhotoEntry({ courseName, city, state, onConfirmed, onManualEntry, onClose }: Props) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<string | null>(null); // data URL
  const [phase, setPhase] = useState<"choose" | "reading" | "review" | "saved">("choose");
  const [read, setRead] = useState<Read | null>(null);
  const [pars, setPars] = useState<number[]>([]);
  const [hcps, setHcps] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [photoUnsupported, setPhotoUnsupported] = useState(false);

  const pickPhoto = () => fileRef.current?.click();

  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      toast({ title: "Photo too large", description: "Use a photo under 8 MB.", variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setPhoto(dataUrl);
      sendForReading(dataUrl);
    };
    reader.readAsDataURL(file);
  };

  const sendForReading = async (dataUrl: string) => {
    setPhase("reading");
    setPhotoUnsupported(false);
    try {
      const res = await apiRequest("POST", "/api/courses/photo-read", { image: dataUrl });
      const data = await res.json();
      setRead(data);
      setPars(data.pars.map((p: number | null) => (typeof p === "number" ? p : EMPTY_PAR)));
      setHcps(data.handicaps.map((h: number | null) => (typeof h === "number" ? h : 0)));
      setPhase("review");
    } catch (err: any) {
      // 501 = vision not configured on the server: photo path unavailable, manual still fine
      setPhotoUnsupported(/not configured|not/i.test(err?.message || ""));
      setPhase("choose");
      toast({
        title: "Couldn't read the photo",
        description: photoUnsupported || err?.message?.includes("not configured")
          ? "Photo reading isn't set up on this server yet — enter the card manually below."
          : "Try retaking the photo (fill the frame, avoid glare), or enter the card manually.",
        variant: "destructive",
      });
    }
  };

  const retake = () => {
    setPhoto(null);
    setRead(null);
    setPhase("choose");
    if (fileRef.current) fileRef.current.value = "";
  };

  const hcpValid =
    hcps.length === 18 && hcps.every((h) => h >= 1 && h <= 18) && new Set(hcps).size === 18;
  const unreadableCells = read ? read.pars.filter((p) => p === null).length + read.handicaps.filter((h) => h === null).length : 0;

  const confirm = async () => {
    if (!hcpValid) {
      toast({ title: "Handicap ranks incomplete", description: "Every hole needs a rank from 1 to 18, no repeats — check the highlighted cells.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await apiRequest("POST", "/api/courses/manual", { courseName, city, state, pars, hcpRanks: hcps });
      onConfirmed(pars, hcps);
      setPhase("saved");
    } catch (err: any) {
      toast({ title: "Couldn't save the card", description: err?.message || "Check the numbers and try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const gridCell = (
    value: number,
    onChange: (v: number) => void,
    idx: number,
    kind: "par" | "hcp",
    flagged: boolean,
  ) => (
    <div key={kind + idx} className="text-center">
      <p className="text-xs text-gray-400 mb-1">{idx + 1}</p>
      <Input
        type="number"
        min={kind === "par" ? 3 : 1}
        max={kind === "par" ? 5 : 18}
        value={value || ""}
        onChange={(e) => {
          const parsed = parseInt(e.target.value);
          if (!isNaN(parsed)) onChange(parsed);
        }}
        className={`w-full text-center p-1 text-sm h-8 ${flagged ? "border-amber-400" : ""}`}
      />
    </div>
  );

  return (
    <div className="mb-5 p-4 border border-primary-200 dark:border-primary-900 bg-primary-50/50 dark:bg-primary-950/20 rounded-lg space-y-4">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => onFile(e.target.files?.[0])}
      />

      {phase === "choose" && (
        <>
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-500 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                {photoUnsupported ? "Enter the scorecard manually" : `No scorecard on file for ${courseName}`}
              </p>
              <p className="text-xs text-gray-500 mt-0.5">
                {photoUnsupported
                  ? "Fill in the par and handicap values below — it saves for everyone after this once."
                  : "Photograph the paper card and check what we read, or type the numbers in. One time, and it's on file for every future group."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {!photoUnsupported && (
              <Button type="button" variant="outline" size="sm" onClick={pickPhoto}>
                <Camera className="w-4 h-4 mr-1.5" /> Photo of the scorecard
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={onManualEntry}>
              <PencilLine className="w-4 h-4 mr-1.5" /> Enter manually
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Skip for now
            </Button>
          </div>
        </>
      )}

      {phase === "reading" && (
        <div className="space-y-3">
          {photo && <img src={photo} alt="Your scorecard" className="max-h-48 rounded-lg mx-auto" />}
          <div className="flex items-center justify-center gap-2 text-sm text-gray-600 dark:text-gray-300">
            <RefreshCw className="w-4 h-4 animate-spin" />
            Reading the par and handicap rows…
          </div>
          <p className="text-xs text-center text-gray-400">Usually takes a few seconds</p>
        </div>
      )}

      {phase === "review" && (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Check what we read</p>
              <p className="text-xs text-gray-500 mt-0.5">
                {unreadableCells > 0
                  ? `${unreadableCells} cell${unreadableCells > 1 ? "s" : ""} we couldn't read clearly — highlighted, please fill them in.`
                  : "Match it against your paper card and fix anything wrong."}
              </p>
            </div>
            {photo && <img src={photo} alt="Your scorecard" className="h-16 rounded border border-gray-200 shrink-0" />}
          </div>
          {(["PAR", "HCP"] as const).map((kind) => (
            <div key={kind}>
              <p className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-2 uppercase tracking-wide">
                {kind === "PAR" ? "Par by hole" : "Handicap rank (1 = hardest)"}
              </p>
              {["Front 9", "Back 9"].map((label, half) => (
                <div key={label} className="mb-2">
                  <p className="text-[10px] text-gray-400 mb-1">{label}</p>
                  <div className="grid grid-cols-9 gap-1">
                    {(kind === "PAR" ? pars : hcps).slice(half * 9, half * 9 + 9).map((v, i) => {
                      const idx = i + half * 9;
                      const flagged =
                        kind === "PAR" ? read?.pars[idx] === null : read?.handicaps[idx] === null;
                      return gridCell(
                        v,
                        (nv) => {
                          if (kind === "PAR") {
                            const next = [...pars];
                            next[idx] = Math.min(6, Math.max(3, nv));
                            setPars(next);
                          } else {
                            const next = [...hcps];
                            next[idx] = nv;
                            setHcps(next);
                          }
                        },
                        idx,
                        kind.toLowerCase() as "par" | "hcp",
                        flagged,
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap gap-2 justify-between items-center">
            <Button type="button" variant="ghost" size="sm" onClick={retake}>
              Use a different photo
            </Button>
            <Button type="button" size="sm" onClick={confirm} disabled={saving}>
              <CheckCircle2 className="w-4 h-4 mr-1.5" />
              {saving ? "Locking it in…" : "Looks right — lock it in"}
            </Button>
          </div>
          <p className="text-[11px] text-gray-400">
            Nothing saves until you confirm. Locking it in puts this card on file for {courseName} — the next group
            here gets it automatically.
          </p>
        </div>
      )}

      {phase === "saved" && (
        <div className="flex items-start gap-2">
          <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{courseName} is on file</p>
            <p className="text-xs text-gray-500 mt-0.5">
              Card saved — par {pars.reduce((a, b) => a + b, 0)}, 18 handicap ranks. Every future group at this
              course starts with the card already filled in.
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} className="mt-1 px-0">
              Continue setting up the game
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
