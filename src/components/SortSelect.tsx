import { ArrowUpDown } from "lucide-react";
import { Select, cx } from "@/components/ui";
import { useT } from "@/i18n";

/** `collapse`: inside a narrow `@container` (< md) only the icon shows; the native picker still opens
 *  on tap and lists the full labels. */
export function SortSelect<T extends string>({ value, onChange, options, className, collapse }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; className?: string; collapse?: boolean }) {
  const t = useT();
  return (
    <div className="relative inline-flex">
      <ArrowUpDown className={cx("pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted", collapse && "@max-md:left-1/2 @max-md:-translate-x-1/2")} />
      <Select
        className={cx("rounded-full text-sm font-medium", className ?? "h-9 w-auto", "pl-8!", collapse && "@max-md:w-9! @max-md:min-w-0 @max-md:px-0! @max-md:text-transparent")}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        aria-label={t("common.sort")}
        title={t("common.sort")}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className={collapse ? "text-fg" : undefined}>{o.label}</option>
        ))}
      </Select>
    </div>
  );
}
