import DomainsList from "./domain-list";
import { H1 } from "@usesend/ui";
import { Button } from "@usesend/ui/src/button";
import { Plus } from "lucide-react";
import Link from "next/link";

export default function DomainsPage() {
  return (
    <div>
      <div className="flex justify-between items-center">
        <H1>Domains</H1>
        <Button asChild>
          <Link href="/domains/add">
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            Add domain
          </Link>
        </Button>
      </div>
      <DomainsList />
    </div>
  );
}
