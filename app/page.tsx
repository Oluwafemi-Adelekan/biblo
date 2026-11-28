import Link from "next/link";
import { Tour } from "@/components/Tour";
import { getSettings } from "@/lib/settings";
import { requirePin } from "@/lib/pin";
import { CaretRight, WarningDiamond } from "@phosphor-icons/react/ssr";
import { Band } from "@/components/ui/Band";
import { Amount, Label, Wordmark } from "@/components/ui/Text";
import { Logo } from "@/components/ui/Logo";
import { CategoryBars } from "@/components/charts/CategoryBars";
import { PaceChart } from "@/components/charts/PaceChart";
import { ExpenseRow } from "@/components/ExpenseRow";
import { MonthPicker } from "@/components/MonthPicker";
import { HeaderPortal } from "@/components/HeaderPortal";
import { MaskIncome } from "@/components/MaskIncome";
import { EyeToggle } from "@/components/EyeToggle";
import { getMonth, getMonthIndex } from "@/lib/data";
import { monthLabel, shortNaira } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; tour?: string }>;
}) {
  await requirePin();
  const { month, tour } = await searchParams;
  const [m, index] = await Promise.all([getMonth(month), getMonthIndex()]);
  const needsALook = m.needsCheck.length;
  const settings = await getSettings();

  return (
    <div className="pb-6 lg:space-y-4 lg:pb-12 lg:pt-4">
      {/* Phone: brand row with the picker. Desktop: the row hides
          and the picker teleports into the fixed header up top. */}
      <Band
        tone="sage"
        pad="none"
        className="sticky top-0 z-10 flex items-center justify-between bg-sage px-5 pt-5 pb-3 lg:hidden"
      >
        <span className="flex items-center gap-1">
          <Logo size={30} className="text-ink" />
          <Wordmark text={m.config.wordmark} className="text-[1.4rem]" />
        </span>
        <HeaderPortal>
          <MonthPicker
            current={m.month}
            counts={index.counts}
            activeMonth={index.activeMonth}
            demoMonth={index.demoMonth}
          />
        </HeaderPortal>
      </Band>

      {/* ---- the one number ------------------------------------ */}
      <Band tone="sage" pad="none" className="lg-card px-5 pt-5 pb-6 lg:px-6 lg:pt-6">
        <div className="flex items-center justify-between gap-3">
          <Label as="h1" tone="dim">
            {m.over ? "Over budget" : "Left to spend"}
          </Label>
          <EyeToggle />
        </div>
        <div className="mt-2">
          <MaskIncome dots="₦••••••" className="text-display text-ink/35">
            <Amount
              value={m.over ? m.overBy : m.left}
              size="display"
              tone={m.over ? "ember" : "default"}
            />
          </MaskIncome>
        </div>

        <div className="mt-4 flex items-center gap-5">
          <span>
            <Label tone="dim">Spent</Label>
            <p className="tnum mt-1 text-meta font-semibold">
              <MaskIncome>{shortNaira(m.spent)}</MaskIncome>
            </p>
          </span>
          <span className="h-7 w-px bg-rule" />
          <span>
            <Label tone="dim">Budget</Label>
            <p className="tnum mt-1 text-meta font-semibold">
              <MaskIncome>{shortNaira(m.budget.total)}</MaskIncome>
            </p>
          </span>
          <span className="h-7 w-px bg-rule" />
          <span>
            <Label tone="dim">Income</Label>
            {/* What actually arrived this month, not the plan - the
                plan lives on the Budget screen. */}
            <p className="tnum mt-1 text-meta font-semibold">
              <MaskIncome>{shortNaira(m.earned)}</MaskIncome>
            </p>
          </span>
        </div>
      </Band>

      {/* Open work shows as a live state in the chat itself, not as
          a count pinned here. Femi asked for the tag to go. */}

      {needsALook > 0 ? (
        <Link
          href="/expenses?check=1"
          className="lg-card flex items-center justify-between gap-3 border-b border-rule bg-bone px-5 py-3.5 text-ink transition-[transform,background-color] duration-press ease-out-strong hover:bg-ink/5 active:scale-[0.99] lg:border-b-0"
        >
          <span className="flex items-center gap-2.5">
            <WarningDiamond size={15} weight="fill" className="text-ember" />
            <span className="text-meta font-medium">
              {needsALook} {needsALook === 1 ? "entry needs" : "entries need"} a look
            </span>
          </span>
          <CaretRight size={16} weight="bold" />
        </Link>
      ) : null}

      {/* ---- pace ----------------------------------------------- */}
      <Band tone="bone" pad="none" className="lg-card px-5 pt-5 pb-5 lg:p-6">
        <Label as="h2" tone="dim">
          Pace
        </Label>
        <div className="mt-4">
          <PaceChart
            daily={m.daily}
            budgetTotal={m.budget.total}
            days={m.days}
            elapsed={m.elapsed}
          />
        </div>
      </Band>

      {/* ---- where it went -------------------------------------- */}
      {m.spent > 0 ? (
      <Band tone="sage" pad="none" className="lg-card pt-5 lg:bg-bone lg:pb-2 lg:pt-6">
        <div className="flex items-center justify-between px-5 pb-3">
          <Label as="h2" tone="dim">
            Where it went
          </Label>
          <Link
            href="/budget"
            className="flex items-center gap-1 text-label uppercase text-ink/55"
          >
            All {m.categoryRows.length}
            <CaretRight size={12} weight="bold" />
          </Link>
        </div>
        <div className="border-y border-rule bg-bone">
          <CategoryBars rows={m.categoryRows} limit={6} month={m.month} from="home" />
        </div>
      </Band>
      ) : null}

      {/* ---- recent --------------------------------------------- */}
      <Band tone="sage" pad="none" className="lg-card pt-5 lg:bg-bone lg:pb-2 lg:pt-6">
        <div className="flex items-center justify-between px-5 pb-3">
          <Label as="h2" tone="dim">
            Recent
          </Label>
          <Link
            href={`/expenses?month=${m.month}&from=home`}
            className="flex items-center gap-1 text-label uppercase text-ink/55"
          >
            All {m.expenses.length}
            <CaretRight size={12} weight="bold" />
          </Link>
        </div>
        {m.recent.length === 0 ? (
          <div className="border-y border-rule bg-bone px-5 py-8 text-center">
            <p className="text-title">Nothing filed yet.</p>
            <Link
              href="/chat"
              className="mt-4 inline-flex bg-ember px-5 py-3 text-label uppercase text-ink transition-transform duration-press ease-out-strong active:scale-[0.97]"
            >
              Add your first expense
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-rule border-y border-rule bg-bone">
            {m.recent.slice(0, 4).map((e, i) => (
              <ExpenseRow
                key={e.id}
                expense={e}
                category={m.categoryById.get(e.categoryId)}
                showDay
                index={i}
                back={month ? `/?month=${month}` : "/"}
              />
            ))}
          </div>
        )}
      </Band>

      {m.isDemo ? (
        <p className="px-5 pt-4 text-label uppercase text-ink/45">
          {monthLabel(m.month)} is sample data
        </p>
      ) : null}

      {/* First visit, or asked for again from Profile. */}
      <Tour key={tour === "1" ? "again" : "first"} run={!settings.toured || tour === "1"} />
    </div>
  );
}
