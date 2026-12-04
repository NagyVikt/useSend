"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@usesend/ui/src/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@usesend/ui/src/form";
import { Input } from "@usesend/ui/src/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@usesend/ui/src/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@usesend/ui/src/select";
import { toast } from "@usesend/ui/src/toaster";
import { ChevronDown, ChevronRight, Lightbulb, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import * as tldts from "tldts";
import { z } from "zod";
import { LimitReason } from "~/lib/constants/plans";
import { useUpgradeModalStore } from "~/store/upgradeModalStore";
import { api } from "~/trpc/react";

const domainSchema = z.object({
  domain: z.string().trim().min(1, "Domain is required"),
  region: z.string().optional(),
});

const domainTip =
  "Use subdomains to separate transactional and marketing email.";

export default function AddDomain() {
  const regionQuery = api.domain.getAvailableRegions.useQuery();
  const limitsQuery = api.limits.get.useQuery({ type: LimitReason.DOMAIN });
  const addDomainMutation = api.domain.createDomain.useMutation();
  const openUpgradeModal = useUpgradeModalStore((s) => s.action.openModal);
  const advancedOptions = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  const utils = api.useUtils();
  const form = useForm<z.infer<typeof domainSchema>>({
    resolver: zodResolver(domainSchema),
    defaultValues: { domain: "", region: "" },
  });
  const domainName = useWatch({ control: form.control, name: "domain" }).trim();
  const regions = regionQuery.data ?? [];
  const singleRegion = regions.length === 1 ? regions[0] : undefined;

  function onDomainAdd(values: z.infer<typeof domainSchema>) {
    if (addDomainMutation.isPending || addDomainMutation.isSuccess) return;

    if (!tldts.getDomain(values.domain)) {
      form.setError(
        "domain",
        { message: "Invalid domain" },
        { shouldFocus: true },
      );
      return;
    }

    if (limitsQuery.data?.isLimitReached) {
      openUpgradeModal(limitsQuery.data.reason);
      return;
    }

    const region = singleRegion || values.region;
    if (!region || !regions.includes(region)) {
      if (advancedOptions.current) advancedOptions.current.open = true;
      form.setError(
        "region",
        { message: "Select a region" },
        { shouldFocus: true },
      );
      return;
    }

    addDomainMutation.mutate(
      { name: values.domain, region },
      {
        onSuccess: (domain) => {
          void utils.domain.domains.invalidate();
          router.push(`/domains/${domain.id}`);
        },
        onError: (error) => toast.error(error.message),
      },
    );
  }

  const isLoading = regionQuery.isLoading || limitsQuery.isLoading;
  const availabilityError = regionQuery.isError
    ? "Sending regions couldn't be loaded. Refresh and try again."
    : !isLoading && regions.length === 0
      ? "No sending region is configured. Ask your administrator to configure SES."
      : null;

  return (
    <div className="grid items-start gap-8 min-[1100px]:grid-cols-2 min-[1100px]:gap-12 xl:gap-16">
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(onDomainAdd)}
          className="min-w-0 space-y-5"
        >
          <FormField
            control={form.control}
            name="domain"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <div className="relative">
                  <FormControl>
                    <Input
                      className="h-9 rounded-xl bg-muted/40 pr-10"
                      placeholder="updates.example.com"
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={253}
                      {...field}
                    />
                  </FormControl>
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label="Domain naming tip"
                        className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-xl text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2"
                      >
                        <Lightbulb className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      className="w-56 p-3 text-sm motion-reduce:animate-none"
                    >
                      {domainTip}
                    </PopoverContent>
                  </Popover>
                </div>
                <FormDescription className="sr-only">
                  {domainTip}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <details ref={advancedOptions} className="group">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md py-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="h-4 w-4 motion-safe:transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              Advanced options
            </summary>
            <div className="space-y-3 pb-1 pt-4 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-200">
              {singleRegion ? (
                <div className="space-y-2">
                  <label
                    htmlFor="domain-region"
                    className="text-sm font-medium"
                  >
                    Region
                  </label>
                  <Input
                    id="domain-region"
                    value={singleRegion}
                    readOnly
                    className="h-9 rounded-xl bg-muted/40"
                  />
                </div>
              ) : (
                <FormField
                  control={form.control}
                  name="region"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Region</FormLabel>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                        disabled={!regions.length}
                      >
                        <FormControl>
                          <SelectTrigger
                            ref={field.ref}
                            className="h-9 rounded-xl bg-muted/40"
                          >
                            <SelectValue placeholder="Select a sending region" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {regions.map((region) => (
                            <SelectItem value={region} key={region}>
                              {region}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              <p className="text-xs leading-relaxed text-muted-foreground">
                You can configure click and open tracking after adding the
                domain.
              </p>
            </div>
          </details>

          {availabilityError && (
            <p role="alert" className="text-sm text-destructive">
              {availabilityError}
            </p>
          )}
          {isLoading && (
            <p role="status" className="text-sm text-muted-foreground">
              Checking available sending regions…
            </p>
          )}
          <Button
            className="h-8 gap-1 rounded-xl px-3 motion-safe:active:scale-[0.98]"
            type="submit"
            disabled={
              addDomainMutation.isPending ||
              addDomainMutation.isSuccess ||
              isLoading ||
              !!availabilityError
            }
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {addDomainMutation.isPending ? "Adding domain…" : "Add domain"}
          </Button>
        </form>
      </Form>

      <div
        aria-hidden="true"
        className="min-w-0 rounded-[1.4rem] border border-border/70 bg-gradient-to-br from-muted/25 via-background to-background p-5 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-sm text-muted-foreground">
            Y
          </div>
          <div className="min-w-0 text-sm">
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 font-semibold">Your Name</span>
              <span className="flex min-w-0 items-center text-muted-foreground">
                <span className="shrink-0">&lt;youremail@</span>
                {domainName ? (
                  <span
                    className="truncate text-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
                    data-domain-preview
                  >
                    {domainName}
                  </span>
                ) : (
                  <span className="h-2.5 w-20 shrink rounded-full bg-muted" />
                )}
                <span className="shrink-0">&gt;</span>
              </span>
            </div>
            <div className="flex items-center gap-1 text-muted-foreground">
              to me <ChevronDown className="h-3 w-3" />
            </div>
          </div>
        </div>
        <div className="mt-4 space-y-3 border-t border-border/70 pb-5 pt-4">
          <div className="h-3 w-3/5 rounded bg-muted" />
          <div className="h-3 w-4/5 rounded bg-muted" />
          <div className="h-3 w-2/3 rounded bg-muted" />
        </div>
      </div>
    </div>
  );
}
