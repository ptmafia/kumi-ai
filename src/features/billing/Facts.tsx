import type { Fact } from "./billingCopy";
import { KeepDates } from "./KeepDates";

/**
 * 确认框里的「会发生什么」（B2）：一问一行——什么时候生效、钱、哪些会变 / 会停什么、能不能撤回。
 * 宽屏两列（标签列给够宽度：日文标签长），窄屏上下排。
 */
export function Facts({ rows }: { rows: Fact[] }) {
  return (
    <dl className="m-0 flex flex-col gap-2 text-ui" data-billing-facts>
      {rows.map((r) => (
        <div key={r.label} className="flex flex-col gap-0.5 sm:grid sm:grid-cols-[minmax(6.5rem,max-content)_minmax(0,1fr)] sm:gap-x-3">
          <dt className="font-medium text-ink">{r.label}</dt>
          <dd className="m-0 min-w-0 text-ink-2">
            <KeepDates text={r.text} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
