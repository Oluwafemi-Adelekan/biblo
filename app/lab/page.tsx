import { notFound } from "next/navigation";
import { requirePin } from "@/lib/pin";
import { Lab } from "@/components/lab/Lab";

/* Local only: on the live site this page does not exist. */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function LabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  await requirePin();
  return (
    <Lab
      suggestions={[
        "How much have I spent on Kemps crackers?",
        "What did I spend on Ribena this month?",
        "How much did fuel cost me in October?",
        "How much have I given Timmy, and how much has he paid back?",
        "What did I spend on transport in November?",
        "How much did my car cost me this month?",
        "Did I log the ₦23,900 bathroom drain?",
        "What should I cut back on next month?",
      ]}
    />
  );
}
