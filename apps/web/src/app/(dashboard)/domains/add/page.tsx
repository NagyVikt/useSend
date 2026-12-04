import { Globe } from "lucide-react";
import Link from "next/link";
import AddDomain from "../add-domain";

export default function AddDomainPage() {
  return (
    <div className="mx-auto w-full max-w-[64rem]">
      <header className="flex items-center gap-4 sm:gap-6">
        <Link
          href="/domains"
          aria-label="Back to domains"
          className="grid h-14 w-14 shrink-0 place-items-center rounded-[1.2rem] border border-border bg-gradient-to-br from-muted via-background to-muted/50 shadow-sm outline-offset-4 transition-colors hover:border-foreground/50 focus-visible:outline focus-visible:outline-2 sm:h-20 sm:w-20"
        >
          <Globe className="h-7 w-7 sm:h-9 sm:w-9" aria-hidden="true" />
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
            Add domain
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Use a domain you own to send email with useSend.
          </p>
        </div>
      </header>

      <div className="relative mt-11 sm:mt-16 sm:border-l sm:border-border sm:pl-10">
        <section className="relative" aria-labelledby="domain-step">
          <span
            aria-hidden="true"
            className="absolute -left-[46px] top-2 hidden h-3 w-3 rounded-full border-2 border-foreground bg-background sm:block"
          />
          <h2 id="domain-step" className="text-xl font-semibold tracking-tight">
            Domain
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose the domain name and region for sending.
          </p>
          <div className="mt-6">
            <AddDomain />
          </div>
        </section>

        <section
          aria-labelledby="dns-step"
          className="relative mt-11 pb-4 sm:mt-16"
        >
          <span
            aria-hidden="true"
            className="absolute -left-[46px] top-2 hidden h-3 w-3 rounded-full border-2 border-border bg-background sm:block"
          />
          <h2
            id="dns-step"
            className="text-xl font-semibold tracking-tight text-muted-foreground"
          >
            DNS records
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The verification records will appear after you add your domain.
          </p>
        </section>
      </div>
    </div>
  );
}
