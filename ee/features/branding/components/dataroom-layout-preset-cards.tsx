// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx: a row of
// selectable cards, one per viewer layout preset.

import type { DataroomLayoutCardId } from "@/ee/features/branding/lib/dataroom-viewer-layout";
import { cn } from "@/lib/utils";

export type DataroomLayoutPresetCardsProps = {
  selectedPreset: DataroomLayoutCardId | "CUSTOM";
  onSelect: (preset: DataroomLayoutCardId) => void;
};

const PRESET_OPTIONS: { id: DataroomLayoutCardId; label: string }[] = [
  { id: "STANDARD", label: "Standard" },
  { id: "STRICT", label: "Strict" },
  { id: "MODERN", label: "Modern" },
  { id: "NOTION", label: "Notion" },
];

export function DataroomLayoutPresetCards({
  selectedPreset,
  onSelect,
}: DataroomLayoutPresetCardsProps) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {PRESET_OPTIONS.map((option) => {
        const isSelected = selectedPreset === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={isSelected}
            onClick={() => onSelect(option.id)}
            className={cn(
              "rounded-md border px-3 py-2 text-left text-xs font-medium",
              isSelected
                ? "border-black bg-gray-50"
                : "border-gray-200 hover:border-gray-400",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
