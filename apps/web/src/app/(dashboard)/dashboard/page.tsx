"use client";

import EmailChart from "./email-chart";
import DashboardFilters from "./dashboard-filters";
import { useUrlState } from "~/hooks/useUrlState";
import { ReputationMetrics } from "./reputation-metrics";

export default function Dashboard() {
  const [days, setDays] = useUrlState("days", "30");
  const [domain, setDomain] = useUrlState("domain");

  return (
    <div>
      <header className="mb-9">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Analytics
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Monitor email delivery, engagement, and sending reputation.
        </p>
      </header>

      <section
        aria-labelledby="email-activity"
        className="border-t py-7 sm:py-9"
      >
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <h2
            id="email-activity"
            className="text-lg font-semibold tracking-tight"
          >
            Email activity
          </h2>
          <DashboardFilters
            days={days ?? "30"}
            setDays={setDays}
            domain={domain}
            setDomain={setDomain}
          />
        </div>
        <EmailChart days={Number(days ?? "30")} domain={domain} />
      </section>

      <section
        aria-labelledby="deliverability"
        className="grid gap-5 border-t py-7 sm:py-9 xl:grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)]"
      >
        <div>
          <h2
            id="deliverability"
            className="text-lg font-semibold tracking-tight"
          >
            Deliverability
          </h2>
          <p className="mt-2 max-w-56 text-sm leading-6 text-muted-foreground">
            Monitor hard bounces and spam complaints across your sending
            domains.
          </p>
        </div>
        <div className="min-w-0">
          <ReputationMetrics days={Number(days ?? "30")} domain={domain} />
        </div>
      </section>
    </div>
  );
}
